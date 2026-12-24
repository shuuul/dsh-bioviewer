/**
 * Host filesystem routes for the MolStudio Server/Local file browser and
 * trajectory auto-pairing.
 *
 * Both routes use DSH's official `ctx.fs` service (`@deepseek-ai/dsh-fs`), so
 * every read and directory listing honours the active backend (local, sandbox,
 * or remote/SSH) and its containment rules.
 *
 * - `GET /bioviewer/ls?sessionId=…[&path=…]` — lists direct children of `path`
 *   (defaulting to the session working directory).
 * - `GET /bioviewer/file?sessionId=…&path=…` — streams raw file bytes up to
 *   {@link MAX_FILE_BYTES}, failing with `413` on `FS_TOO_LARGE`.
 *
 * @module dsh-bioviewer/host/fs-route
 */
import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
// Type-only: brings in `ctx.webServer`, `ctx.fs`, and `ctx.workingDirectory`.
import type {} from "@deepseek-ai/dsh-fs";
import type {} from "@deepseek-ai/dsh-host-webserver";
import type {} from "@deepseek-ai/dsh-working-directory";

/** Absolute pathname of the directory listing route. */
export const LS_ROUTE_PATH = "/bioviewer/ls";
/** Absolute pathname of the raw file bytes route. */
export const FILE_ROUTE_PATH = "/bioviewer/file";
/** Upper bound on a single file read (256 MiB covers large cryo-EM maps and MD trajectories). */
export const MAX_FILE_BYTES = 256 * 1024 * 1024;
/** Minimum uncompressed file size to stream as HTTP gzip when the client accepts it. */
export const FILE_GZIP_MIN_BYTES = 16 * 1024;

function acceptsGzip(req: IncomingMessage): boolean {
  const header = req.headers["accept-encoding"];
  const raw = Array.isArray(header) ? header.join(",") : (header ?? "");
  return /\bgzip\b/i.test(raw);
}

interface SessionLookupFace {
  get?(sessionId: string): { header?: { cwd?: string } } | undefined;
}

function errorBody(code: string, message: string): { ok: false; error: { code: string; message: string } } {
  return { ok: false, error: { code, message } };
}

function writeJson(res: ServerResponse, status: number, body: unknown): void {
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

function isExactPath(url: URL, path: string): boolean {
  return url.pathname.replace(/\/+$/, "") === path;
}

function sessionCwdForId(ctx: Context, sessionId: string): string | undefined {
  const sessions = ctx.get("sessions") as SessionLookupFace | undefined;
  const session = sessions?.get?.(sessionId);
  if (session !== undefined) {
    const committed = ctx.get("workingDirectory")?.get(session as never);
    if (committed !== undefined && committed !== "") return committed;
    const headerCwd = session.header?.cwd;
    if (headerCwd !== undefined && headerCwd !== "") return headerCwd;
  }
  return undefined;
}

function fsErrorStatus(cause: unknown): { status: number; code: string; message: string } {
  const message = cause instanceof Error ? cause.message : String(cause);
  const code = typeof cause === "object" && cause !== null && "code" in cause
    ? String((cause as { code: unknown }).code)
    : "fs-error";
  if (code === "FS_NOT_FOUND" || code === "ENOENT") return { status: 404, code, message };
  if (code === "FS_TOO_LARGE") return { status: 413, code, message };
  if (code === "FS_ACCESS_DENIED" || code === "EACCES" || code === "EPERM") return { status: 403, code, message };
  return { status: 400, code, message };
}

/**
 * Register the fenced `GET /bioviewer/ls` and `GET /bioviewer/file` routes.
 *
 * Returns a no-op disposer when `webServer` is absent (matching the other host routes).
 */
export function registerFsRoutes(ctx: Context): () => void {
  const webServer = ctx.get("webServer");
  if (webServer === undefined) {
    ctx.logger.warn(
      `[dsh-bioviewer] no web server on this host; the ${LS_ROUTE_PATH} and ${FILE_ROUTE_PATH} routes are not registered`,
    );
    return () => {};
  }

  const disposeLs = webServer.register({
    kind: "prefix",
    path: LS_ROUTE_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      if (req.method !== "GET") {
        writeJson(res, 405, errorBody("method-error", "method not allowed"));
        return;
      }
      const url = new URL(req.url ?? "/", "http://dsh.internal");
      if (!isExactPath(url, LS_ROUTE_PATH)) {
        writeJson(res, 404, errorBody("not-found", "unknown route"));
        return;
      }
      const sessionId = url.searchParams.get("sessionId");
      if (sessionId === null || sessionId === "") {
        writeJson(res, 400, errorBody("bad-request", "sessionId is required"));
        return;
      }
      const fs = ctx.get("fs");
      if (fs === undefined) {
        writeJson(res, 503, errorBody("unavailable", "host filesystem service is not available"));
        return;
      }

      const controller = new AbortController();
      res.once("close", () => {
        if (!res.writableEnded) controller.abort();
      });
      try {
        const cwd = sessionCwdForId(ctx, sessionId);
        const requested = url.searchParams.get("path");
        const target = await fs.resolve(requested !== null && requested !== "" ? requested : ".", {
          ...(cwd === undefined ? {} : { cwd }),
          signal: controller.signal,
        });
        const resolvedCwd = fs.processPath(target);
        const rawEntries = await fs.listDir(target, controller.signal);
        const entries = rawEntries
          .filter((entry) => entry.type === "file" || entry.type === "directory")
          .map((entry) => ({
            name: entry.name,
            path: fs.processPath(entry.target),
            kind: entry.type as "file" | "directory",
            ...(entry.size === undefined ? {} : { size: entry.size }),
          }));
        const parentDir = dirname(resolvedCwd);
        const parent = parentDir === resolvedCwd ? null : parentDir;
        writeJson(res, 200, { ok: true, value: { cwd: resolvedCwd, parent, entries } });
      } catch (cause) {
        if (controller.signal.aborted) return;
        const err = fsErrorStatus(cause);
        writeJson(res, err.status, errorBody(err.code, err.message));
      }
    },
  });

  const disposeFile = webServer.register({
    kind: "prefix",
    path: FILE_ROUTE_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      if (req.method !== "GET") {
        writeJson(res, 405, errorBody("method-error", "method not allowed"));
        return;
      }
      const url = new URL(req.url ?? "/", "http://dsh.internal");
      if (!isExactPath(url, FILE_ROUTE_PATH)) {
        writeJson(res, 404, errorBody("not-found", "unknown route"));
        return;
      }
      const sessionId = url.searchParams.get("sessionId");
      if (sessionId === null || sessionId === "") {
        writeJson(res, 400, errorBody("bad-request", "sessionId is required"));
        return;
      }
      const requested = url.searchParams.get("path");
      if (requested === null || requested === "") {
        writeJson(res, 400, errorBody("bad-request", "path is required"));
        return;
      }
      const fs = ctx.get("fs");
      if (fs === undefined) {
        writeJson(res, 503, errorBody("unavailable", "host filesystem service is not available"));
        return;
      }

      const controller = new AbortController();
      res.once("close", () => {
        if (!res.writableEnded) controller.abort();
      });
      try {
        const cwd = sessionCwdForId(ctx, sessionId);
        const target = await fs.resolve(requested, {
          ...(cwd === undefined ? {} : { cwd }),
          signal: controller.signal,
        });
        const bytes = await fs.readBytes(target, controller.signal, MAX_FILE_BYTES);
        if (controller.signal.aborted || res.headersSent) return;
        const payload = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const alreadyGz = requested.toLowerCase().endsWith(".gz");
        if (!alreadyGz && payload.byteLength >= FILE_GZIP_MIN_BYTES && acceptsGzip(req)) {
          res.writeHead(200, {
            "content-type": "application/octet-stream",
            "content-encoding": "gzip",
            vary: "accept-encoding",
            "cache-control": "no-store",
          });
          await pipeline(Readable.from([payload]), createGzip({ level: 6 }), res, {
            signal: controller.signal,
          });
          return;
        }
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "cache-control": "no-store",
          "content-length": String(payload.byteLength),
        });
        res.end(payload);
      } catch (cause) {
        if (controller.signal.aborted) return;
        const err = fsErrorStatus(cause);
        writeJson(res, err.status, errorBody(err.code, err.message));
      }
    },
  });

  return () => {
    disposeFile();
    disposeLs();
  };
}
