/**
 * The host routes the sidebar polls and answers for agent-triggered viewing and
 * analysis.
 *
 * Two long polls share one fenced pattern:
 *
 * - `GET /bioviewer/open?sessionId=…` — the next `bio_open` / `bio_add` request;
 * - `GET /bioviewer/command?sessionId=…` — the next `bio_measure` / `bio_align`
 *   command.
 *
 * and the analysis round trip closes over `POST /bioviewer/result`, where the
 * client posts the command's numbers back. Each poll is held open for a bounded
 * time ({@link OPEN_HOLD_MS} / {@link COMMAND_HOLD_MS}) and answers `null` when
 * it expires, so an idle sidebar parks one request instead of holding a socket.
 *
 * The response envelope is better-sidebar's (`{ ok: true, value }` /
 * `{ ok: false, error }`), and so is the auth fence:
 * `ctx.connection.requestRejection(req) === undefined` is the only thing that
 * admits a request, because Host/Origin and browser authentication are the
 * host's decision, never a plugin's
 * (`node_modules/dsh-better-sidebar/src/index.ts:1411`). The fence runs before
 * the method, URL or body is read: an unfenced route is reachable by any page
 * that can reach the port.
 *
 * The paths are registered without a leading-slash URL on the client side (see
 * `src/client/transport.ts`) so they survive a reverse proxy that mounts the
 * GUI under a sub-path; the constants here are the host-side half of that
 * contract.
 *
 * @module dsh-bioviewer/host/route
 */
import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
// Type-only: brings in the `ctx.webServer` augmentation (a host package, erased
// at build time — the plugin never value-imports it).
import type {} from "@deepseek-ai/dsh-host-webserver";
import { parseCommandSubmission } from "../shared/commands";
import type { CommandRegistry } from "./commands";
import type { OpenRegistry } from "./registry";

/** Absolute pathname of the open poll route (no trailing slash). */
export const OPEN_ROUTE_PATH = "/bioviewer/open";
/** Absolute pathname of the command poll route (no trailing slash). */
export const COMMAND_ROUTE_PATH = "/bioviewer/command";
/** Absolute pathname of the result POST route (no trailing slash). */
export const RESULT_ROUTE_PATH = "/bioviewer/result";

/**
 * How long one open poll is held before it answers `null`.
 *
 * Short enough that a proxy's idle timeout is never the thing that ends the
 * request, long enough that an idle sidebar costs a few requests per minute
 * instead of a spin loop. The client re-polls immediately on `null`.
 */
export const OPEN_HOLD_MS = 25_000;

/**
 * How long one command poll is held before it answers `null`.
 *
 * Same trade-off as {@link OPEN_HOLD_MS}, and deliberately **shorter than the
 * tool budget** (`COMMAND_WAIT_MS`, 60 s in `./commands.ts`): a command can sit
 * in the queue for up to one hold before a loop picks it up, and the remaining
 * time has to cover the engine's own work.
 */
export const COMMAND_HOLD_MS = 25_000;

/**
 * The host request-admission face these routes fence against.
 *
 * Structural, and declared locally on purpose: the service is provided by the
 * host's connection layer, and no installed `@deepseek-ai/*` package augments
 * `ctx` with it, so there is no type to import. This mirrors better-sidebar's
 * own structural declaration
 * (`dsh-better-sidebar/src/context-types.ts:120-123`).
 */
interface ConnectionFace {
  requestRejection(request: { headers: Record<string, string | string[] | undefined> }): 401 | 403 | undefined;
}

/** The failure envelope every rejection answers with. */
function errorBody(code: string, message: string): { ok: false; error: { code: string; message: string } } {
  return { ok: false, error: { code, message } };
}

/** Write one JSON response, or tear the socket down if it is already committed. */
function writeJson(res: ServerResponse, status: number, body: unknown): void {
  // A response that already went out cannot carry an envelope: `writeHead` would
  // throw ERR_HTTP_HEADERS_SENT and turn a harmless disconnect into a route
  // crash. Same guard as better-sidebar's `writeJson` (src/wire.ts:119-132).
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

/**
 * Apply the host's own admission policy.
 *
 * A host that cannot answer the policy question cannot admit the request
 * either, so a missing `connection` service is a 403 rather than an open door.
 *
 * @returns `true` when the request may proceed; `false` after a 403 was written.
 */
function admit(ctx: Context, req: IncomingMessage, res: ServerResponse): boolean {
  // Fence FIRST, before the method, the URL or anything else is read.
  const connection = ctx.get("connection") as ConnectionFace | undefined;
  const rejection = connection === undefined ? 403 : connection.requestRejection(req);
  if (rejection !== undefined) {
    writeJson(res, 403, errorBody("forbidden", "forbidden"));
    return false;
  }
  return true;
}

/**
 * Whether a request targets exactly one route.
 *
 * `kind: 'prefix'` also matches `<path>/<anything>`; only the route itself is a
 * poll, so anything deeper is not found rather than silently parked on the
 * same queue.
 */
function isExactPath(url: URL, path: string): boolean {
  return url.pathname.replace(/\/+$/, "") === path;
}

/**
 * Register the open long-poll route.
 *
 * A host without a web server (a stripped-down composition) is logged and
 * skipped rather than thrown at, so the plugin's other half still mounts.
 *
 * @param ctx - host plugin context (carries `webServer` and `connection`).
 * @param registry - the open-request registry the poll waits on.
 * @returns a disposer that removes the route.
 */
export function registerOpenRoute(ctx: Context, registry: OpenRegistry): () => void {
  const webServer = ctx.get("webServer");
  if (webServer === undefined) {
    ctx.logger.warn(
      `[dsh-bioviewer] no web server on this host; the ${OPEN_ROUTE_PATH} route is not registered`,
    );
    return () => {};
  }

  return webServer.register({
    kind: "prefix",
    path: OPEN_ROUTE_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      if (!admit(ctx, req, res)) return;

      if (req.method !== "GET") {
        writeJson(res, 405, errorBody("method-error", "method not allowed"));
        return;
      }

      const url = new URL(req.url ?? "/", "http://dsh.internal");
      if (!isExactPath(url, OPEN_ROUTE_PATH)) {
        writeJson(res, 404, errorBody("not-found", "unknown route"));
        return;
      }

      const sessionId = url.searchParams.get("sessionId");
      if (sessionId === null || sessionId === "") {
        writeJson(res, 400, errorBody("bad-request", "sessionId is required"));
        return;
      }

      // A reader who navigates away (or switches session) aborts the poll: the
      // `close` event must free the parked waiter immediately instead of
      // leaving it to swallow the next open for this session.
      const controller = new AbortController();
      let closed = false;
      const onClose = (): void => {
        closed = true;
        controller.abort();
      };
      res.once("close", onClose);
      try {
        const request = await registry.wait(sessionId, {
          signal: controller.signal,
          timeoutMs: OPEN_HOLD_MS,
        });
        // Nobody is listening on a closed response; answering would write into
        // a destroyed socket for no reader.
        if (closed) return;
        writeJson(res, 200, { ok: true, value: { request } });
      } finally {
        res.off("close", onClose);
      }
    },
  });
}

/** How much of a result body we are willing to buffer before rejecting it. */
const RESULT_BODY_MAX_CHARS = 256 * 1024;

/** One JSON body read: the parsed value, or the reason it could not be used. */
type BodyRead = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly message: string };

/**
 * Read one JSON request body with a size cap.
 *
 * The cap is intentionally small: the largest honest payload is an FSC curve or
 * a prediction summary, which are tens of kilobytes at most. A body past the cap
 * is bad input, not an invitation to buffer unbounded data from the browser.
 */
async function readJsonBody(req: IncomingMessage): Promise<BodyRead> {
  let text = "";
  try {
    for await (const chunk of req) {
      text += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (text.length > RESULT_BODY_MAX_CHARS) {
        return { ok: false, message: `the result body exceeds ${RESULT_BODY_MAX_CHARS} characters` };
      }
    }
  } catch {
    return { ok: false, message: "the result body could not be read" };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, message: "the result body is not JSON" };
  }
}

/**
 * Register the analysis round trip: the command poll and the result POST.
 *
 * Both routes are siblings of the open poll and use the same fence and
 * envelope. They share one disposer because a host that has one has the other:
 * a command poll without a result route would hand the client work whose answer
 * has nowhere to go.
 *
 * @param ctx - host plugin context (carries `webServer` and `connection`).
 * @param registry - the command registry the poll and the result route share.
 * @returns a disposer that removes both routes.
 */
export function registerCommandRoutes(ctx: Context, registry: CommandRegistry): () => void {
  const webServer = ctx.get("webServer");
  if (webServer === undefined) {
    ctx.logger.warn(
      "[dsh-bioviewer] no web server on this host; the "
        + `${COMMAND_ROUTE_PATH} and ${RESULT_ROUTE_PATH} routes are not registered`,
    );
    return () => {};
  }

  const disposePoll = webServer.register({
    kind: "prefix",
    path: COMMAND_ROUTE_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      if (!admit(ctx, req, res)) return;

      if (req.method !== "GET") {
        writeJson(res, 405, errorBody("method-error", "method not allowed"));
        return;
      }

      const url = new URL(req.url ?? "/", "http://dsh.internal");
      if (!isExactPath(url, COMMAND_ROUTE_PATH)) {
        writeJson(res, 404, errorBody("not-found", "unknown route"));
        return;
      }

      const sessionId = url.searchParams.get("sessionId");
      if (sessionId === null || sessionId === "") {
        writeJson(res, 400, errorBody("bad-request", "sessionId is required"));
        return;
      }

      // Same disconnect discipline as the open poll: a closed response frees its
      // waiter at once, so it can never swallow the next command.
      const controller = new AbortController();
      let closed = false;
      const onClose = (): void => {
        closed = true;
        controller.abort();
      };
      res.once("close", onClose);
      try {
        const command = await registry.wait(sessionId, {
          signal: controller.signal,
          timeoutMs: COMMAND_HOLD_MS,
        });
        if (closed) return;
        writeJson(res, 200, { ok: true, value: { command } });
      } finally {
        res.off("close", onClose);
      }
    },
  });

  const disposeResult = webServer.register({
    kind: "prefix",
    path: RESULT_ROUTE_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      if (!admit(ctx, req, res)) return;

      if (req.method !== "POST") {
        writeJson(res, 405, errorBody("method-error", "method not allowed"));
        return;
      }

      const url = new URL(req.url ?? "/", "http://dsh.internal");
      if (!isExactPath(url, RESULT_ROUTE_PATH)) {
        writeJson(res, 404, errorBody("not-found", "unknown route"));
        return;
      }

      const body = await readJsonBody(req);
      if (!body.ok) {
        writeJson(res, 400, errorBody("bad-request", body.message));
        return;
      }
      const submission = parseCommandSubmission(body.value);
      if (submission === undefined) {
        writeJson(res, 400, errorBody("bad-request", "expected { sessionId, result } with a valid result envelope"));
        return;
      }

      // `accepted: false` is a race (the tool already timed out, or the POST is a
      // duplicate), not a malformed request, so it is still a 200 envelope.
      const accepted = registry.submit(submission.sessionId, submission.result);
      writeJson(res, 200, { ok: true, value: { accepted } });
    },
  });

  return () => {
    disposeResult();
    disposePoll();
  };
}
