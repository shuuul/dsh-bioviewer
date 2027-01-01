/**
 * Client half of agent-triggered opening: the loop that receives an
 * `bio_open` request from the host and shows it.
 *
 * Since spec 012 an open lands as a **MolStudio tab inside the BioViewer
 * workspace** (one DSH sidebar tab, N MolStudio tabs): `bio_open` adds a
 * workspace tab, `bio_add` stacks into the workspace's *active* studio. The
 * per-file viewers are still the fallback when no workspace is mounted — a
 * session whose only viewer is a file-tree tab must keep working — and the
 * workspace is created by opening its sidebar tab and waiting (bounded) for it
 * to register itself.
 *
 * The transport is a **long poll** rather than a WebSocket. The host holds one
 * `GET bioviewer/open?sessionId=…` open until it has something to push (or its
 * ~25 s hold expires), so an idle sidebar costs one parked request instead of a
 * reconnect loop, and there is no upgrade handshake to get wrong behind a proxy.
 * Consume-once on the host side means a request reaches exactly one client, the
 * same guarantee better-sidebar's agent-open socket gives.
 *
 * The loop is scoped to the **active session**: an open queued for a sidebar the
 * reader has navigated away from is dropped rather than landing in the wrong
 * conversation, which is why a session change aborts the in-flight poll.
 *
 * @module dsh-bioviewer/client/agent-opens
 */
import { isOpenRequest, type OpenRequest } from "../shared/opens";
import { loadIntoStudio } from "./load";
import { payloadFromOpenRequest, type PairTrajectory, type ReadBioFile } from "./open-payload";
import type { ViewerPayload } from "./payload";
import {
  clearOpening,
  enqueuePending,
  isOpening,
  latestStudio,
  markOpening,
  setStudioReadyHandler,
  takePending,
  type StudioHandle,
} from "./studios";
import { pluginRouteUrl } from "./transport";
import { waitForWorkspace, workspaceFor, type WorkspaceEntry } from "./workspaces";

/** Our host route, written without a leading slash (see `./transport.ts`). */
export const OPEN_ROUTE = "bioviewer/open";

/**
 * Descriptor id of the tab a database structure opens into when no workspace is
 * mounted. It is `hidden` because it is only ever opened programmatically, never
 * from the `+` menu.
 */
export const STRUCTURE_TAB_ID = "dsh-bioviewer:structure";

/**
 * Descriptor id of the single workspace tab (`src/client/workspace.tsx`).
 *
 * `bio_open` opens it through the host when it is not mounted yet and waits for
 * the component to register itself; the file action uses the same path.
 */
export const WORKSPACE_TAB_ID = "dsh-bioviewer:workspace";

/**
 * How long to wait for the workspace tab to mount.
 *
 * `openTab()` is fire-and-forget: the host renders the tab on a later paint, so
 * an immediately following `addTab()` would have no handle. The wait is
 * bounded because a workspace that never mounts must fall back to the per-file
 * viewer instead of leaving the open hanging forever.
 */
export const WORKSPACE_OPEN_TIMEOUT_MS = 10_000;

/**
 * The slice of the better-sidebar service this module drives.
 *
 * Structural on purpose: the poller is the part worth testing, and a fake sink
 * should not have to satisfy the whole service interface.
 */
export interface OpenSink {
  openFile(scope: { sessionId: string }, path: string, title?: string): void;
  openTab(seed: { type: string; path?: string; title?: string }, scope?: { sessionId: string }): void;
}

export interface PollOptions {
  readonly sessionId: string;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
  readonly routeUrl?: (route: string) => string;
}

/**
 * One long poll.
 *
 * @returns the queued request, or `null` when the host's hold expired with
 * nothing to push.
 * @throws on a transport failure or a non-`ok` envelope, so the caller can back
 * off instead of spinning.
 */
export async function pollOpenRequest(options: PollOptions): Promise<OpenRequest | null> {
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const routeUrl = options.routeUrl ?? pluginRouteUrl;

  const url = new URL(routeUrl(OPEN_ROUTE));
  url.searchParams.set("sessionId", options.sessionId);

  const response = await doFetch(url.toString(), {
    method: "GET",
    credentials: "same-origin",
    headers: { accept: "application/json" },
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  if (!response.ok) {
    throw new Error(`dsh-bioviewer: the open poll failed with HTTP ${response.status}`);
  }

  const body = (await response.json()) as { ok?: unknown; value?: { request?: unknown } };
  if (body?.ok !== true) throw new Error("dsh-bioviewer: the open poll returned an error envelope");

  const request = body.value?.request;
  if (request === null || request === undefined) return null;
  if (!isOpenRequest(request)) {
    // The wire is ours, so this means a version skew between the two halves.
    // Dropping it beats throwing the poll loop into a retry storm.
    console.warn("[dsh-bioviewer] ignoring an open request with an unrecognised shape", request);
    return null;
  }
  return request;
}

/**
 * Show one request.
 *
 * A file opens in the editor pane, where our registered viewer takes over. A
 * database structure has no address to claim, so it opens our own tab with the
 * accession as its path seed — the component parses it back with the same
 * `parseOpenTarget` the tool used.
 */
export function dispatchOpen(sink: OpenSink, sessionId: string, request: OpenRequest): void {
  if (request.kind === "file" || request.kind === "sequence") {
    // Without a workspace there is no sequence viewer fallback; opening the
    // first frame is still more useful than a blank tab, and the workspace path
    // (the normal route) shows all frames.
    sink.openFile({ sessionId }, request.kind === "file" ? request.path : request.paths[0]!, request.title);
    return;
  }
  sink.openTab(
    { type: STRUCTURE_TAB_ID, path: `${request.source}:${request.id}`, title: request.title },
    { sessionId },
  );
}

/**
 * Make sure a session has a mounted workspace, opening its sidebar tab when not.
 *
 * @returns the live workspace, or `undefined` when the tab never registered —
 * the caller then falls back to the per-file viewer rather than hanging.
 */
export async function ensureWorkspace(
  sink: OpenSink,
  sessionId: string,
  options: { readonly timeoutMs?: number; readonly signal?: AbortSignal } = {},
): Promise<WorkspaceEntry | undefined> {
  const live = workspaceFor(sessionId);
  if (live !== undefined) return live;
  sink.openTab({ type: WORKSPACE_TAB_ID }, { sessionId });
  const entry = await waitForWorkspace(sessionId, {
    timeoutMs: options.timeoutMs ?? WORKSPACE_OPEN_TIMEOUT_MS,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  // The tab may have mounted and been replaced (a StrictMode double mount, HMR)
  // between the registration and this continuation: use the live one, never a
  // registration that has already been disposed.
  return entry === undefined ? undefined : workspaceFor(sessionId) ?? entry;
}

/** Where one request landed, for the caller's log and the tests. */
export interface WorkspaceDelivery {
  readonly via: "workspace";
  /** The MolStudio tab, when the delivery created one. */
  readonly tabId: string | undefined;
}

/**
 * Load a resolved payload into a **new** workspace tab.
 *
 * The payload is fetched before the tab is created, so a path that cannot be
 * read leaves no empty tab behind. Loading goes through `loadIntoStudio`, which
 * is the one place that routes a payload and replaces a same-label object.
 */
export async function openPayloadInWorkspace(
  workspace: WorkspaceEntry,
  payload: ViewerPayload,
  title: string,
  signal?: AbortSignal,
): Promise<WorkspaceDelivery> {
  const { tab, studio } = await workspace.addTab({ title });
  await loadIntoStudio(studio, payload, signal);
  return { via: "workspace", tabId: tab.id };
}

/**
 * `bio_open` inside a mounted workspace: one request, one MolStudio tab.
 *
 * The title is what the model and the canvas see, so it becomes the tab title
 * instead of MolStudio's generic "Tab N".
 */
export async function openInWorkspace(
  workspace: WorkspaceEntry,
  request: OpenRequest,
  readFile: ReadBioFile,
  signal?: AbortSignal,
  pair?: PairTrajectory,
): Promise<WorkspaceDelivery> {
  const payload = await payloadFromOpenRequest(request, readFile, signal, pair);
  return openPayloadInWorkspace(workspace, payload, request.title, signal);
}

/**
 * `bio_add` inside a mounted workspace: stack into the **active** studio.
 *
 * There is no tab selection on the workspace handle, so the user's active tab
 * is the only target: that is the canvas they are looking at, and the studio an
 * analysis tool addresses. Errors surface through the workspace's own banner and
 * the loop's `onError`, exactly like a failed per-file load.
 */
export async function addToWorkspace(
  workspace: WorkspaceEntry,
  request: OpenRequest,
  readFile: ReadBioFile,
  signal?: AbortSignal,
  pair?: PairTrajectory,
): Promise<WorkspaceDelivery> {
  const payload = await payloadFromOpenRequest(request, readFile, signal, pair);
  const studio = await workspace.activeStudio();
  await loadIntoStudio(studio, payload, signal);
  return { via: "workspace", tabId: workspace.activeTabId };
}

/**
 * Route one agent request: `open` always makes a tab; `add` stacks into the
 * live studio, or opens a tab if this session has none yet. Adds that arrive
 * while that first tab is still mounting wait and flush when it registers.
 */
export function handleViewerRequest(
  sink: OpenSink,
  sessionId: string,
  request: OpenRequest,
  add: (handle: StudioHandle, request: OpenRequest) => void,
): void {
  if (request.mode === "add") {
    const live = latestStudio(sessionId);
    if (live !== undefined) {
      add(live, request);
      return;
    }
    if (isOpening(sessionId)) {
      enqueuePending(sessionId, request);
      return;
    }
  }
  markOpening(sessionId);
  try {
    dispatchOpen(sink, sessionId, request);
  } catch (error) {
    // A failed dispatch leaves no tab to host the studio: unmark so a later
    // `add` retries a fresh tab instead of parking in `pending` forever.
    clearOpening(sessionId);
    throw error;
  }
}

/** An abortable delay. Resolves early — never rejects — when the signal fires. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export interface AgentOpenLoopOptions {
  /** The active session, or undefined while none is mounted. */
  readonly getSessionId: () => string | undefined;
  /** Subscribe to sidebar state changes (used to notice a session switch). */
  readonly subscribeSession: (listener: () => void) => () => void;
  readonly sink: OpenSink;
  /** Fetch a workspace file's bytes so `bio_add` can load it into a live studio. */
  readonly readFile?: ReadBioFile;
  /**
   * Pair an MD coordinate file with its topology sibling.
   *
   * `bio_open traj.xtc` reaches the same rule a file-tree click does, so the
   * model is not the one caller that cannot open a trajectory.
   */
  readonly pairTrajectory?: PairTrajectory;
  readonly fetchImpl?: typeof fetch;
  readonly routeUrl?: (route: string) => string;
  /** Reports transport failures; the loop keeps running. */
  readonly onError?: (error: unknown) => void;
  readonly retryDelayMs?: number;
  readonly maxRetryDelayMs?: number;
  /**
   * Floor on the interval between polls.
   *
   * The host holds a poll open for ~25 s, so a normal idle loop makes roughly
   * two requests a minute. But nothing enforces that: a proxy that buffers or
   * terminates the response early, or any future change to the host's hold,
   * would turn this loop into a hot request storm. This floor bounds the request
   * rate regardless of how fast the host answers.
   */
  readonly minPollIntervalMs?: number;
  /**
   * How long an open waits for the workspace tab it just requested.
   *
   * Defaults to {@link WORKSPACE_OPEN_TIMEOUT_MS}. Exposed so a test can prove
   * the timeout path without waiting the real ten seconds.
   */
  readonly workspaceOpenTimeoutMs?: number;
}

/**
 * Start receiving agent opens.
 *
 * @returns a disposer that stops the loop and releases the in-flight poll.
 */
export function startAgentOpens(options: AgentOpenLoopOptions): () => void {
  const retryDelay = options.retryDelayMs ?? 1_000;
  const maxRetryDelay = options.maxRetryDelayMs ?? 15_000;
  const minPollInterval = options.minPollIntervalMs ?? 250;
  const stopped = new AbortController();

  const readFile: ReadBioFile =
    options.readFile ??
    (async (path) => {
      throw new Error(`dsh-bioviewer: the bio request for "${path}" needs the host file route`);
    });

  const addToStudio = (handle: StudioHandle, request: OpenRequest): void => {
    void payloadFromOpenRequest(request, readFile, stopped.signal, options.pairTrajectory)
      .then((payload) => loadIntoStudio(handle.studio, payload, stopped.signal))
      .catch((error: unknown) => {
        handle.reportError(error);
        options.onError?.(error);
      });
  };

  /**
   * Route one request to the surface that should show it.
   *
   * A mounted workspace owns both modes: `open` creates a MolStudio tab, `add`
   * stacks into the active one. Without a workspace, `open` first tries to
   * create it — the spec's "one sidebar tab" surface — and only falls back to
   * the pre-012 per-file viewer when that tab never mounts. `add` keeps the
   * legacy newest-studio/queue path, because a session may legitimately be
   * looking at a per-file tab and `bio_add` must still reach it.
   */
  const routeRequest = async (sessionId: string, request: OpenRequest): Promise<void> => {
    const workspace = workspaceFor(sessionId);
    if (request.mode === "open") {
      try {
        if (workspace !== undefined) {
          await openInWorkspace(workspace, request, readFile, stopped.signal, options.pairTrajectory);
          return;
        }
        const opened = await ensureWorkspace(options.sink, sessionId, {
          signal: stopped.signal,
          timeoutMs: options.workspaceOpenTimeoutMs ?? WORKSPACE_OPEN_TIMEOUT_MS,
        });
        if (opened !== undefined) {
          await openInWorkspace(opened, request, readFile, stopped.signal, options.pairTrajectory);
          return;
        }
      } catch (error) {
        // The workspace path was taken; falling through would open the request a
        // second time in a per-file viewer.
        options.onError?.(error);
        return;
      }
    } else if (workspace !== undefined) {
      try {
        await addToWorkspace(workspace, request, readFile, stopped.signal, options.pairTrajectory);
      } catch (error) {
        options.onError?.(error);
      }
      return;
    }
    // No workspace: the pre-012 per-file viewer / hidden structure tab. A loop
    // that stopped while the bounded wait was running (session switch, dispose)
    // must not dispatch into the new session.
    if (stopped.signal.aborted) return;
    handleViewerRequest(options.sink, sessionId, request, addToStudio);
  };

  setStudioReadyHandler((sessionId, handle) => {
    for (const queued of takePending(sessionId)) addToStudio(handle, queued);
  });

  // Reading the session id must never throw out of the loop: the accessor walks
  // a service the host owns, and one bad call would otherwise kill the poller
  // for the rest of the page's life.
  const readSessionId = (): string | undefined => {
    try {
      return options.getSessionId();
    } catch (error) {
      options.onError?.(error);
      return undefined;
    }
  };

  let sessionId = readSessionId();
  let inFlight: AbortController | undefined;

  // Held as `unknown`: `subscribeSession` comes from the host, and a value that
  // is not a disposer must not turn teardown into a throw — by then `apply()`
  // and every other registration have already succeeded.
  let unsubscribe: unknown = () => {};
  try {
    unsubscribe = options.subscribeSession(() => {
      const next = readSessionId();
      if (next === sessionId) return;
      sessionId = next;
      // Drop the poll for the session we just left: its answer would open a file
      // in a conversation the reader is no longer looking at.
      inFlight?.abort();
    });
  } catch (error) {
    options.onError?.(error);
  }

  void (async () => {
    let backoff = 0;
    while (!stopped.signal.aborted) {
      // Re-read the id every iteration instead of trusting the cached copy. The
      // subscription is not a guaranteed notification: a snapshot that was
      // already correct when the page booted (a restored session) never fires a
      // change, and the loop would then poll a stale id forever — the host parks
      // the poll, the tool reports `no-client`, and nothing on either side looks
      // broken. The subscription still exists, because it is what aborts a poll
      // for a conversation the reader has left.
      const current = readSessionId();
      if (current !== sessionId) {
        sessionId = current;
        inFlight?.abort();
      }
      if (current === undefined) {
        await sleep(retryDelay, stopped.signal);
        continue;
      }

      const controller = new AbortController();
      inFlight = controller;
      const stopInFlight = (): void => {
        controller.abort();
      };
      stopped.signal.addEventListener("abort", stopInFlight, { once: true });

      try {
        const startedAt = Date.now();
        const request = await pollOpenRequest({
          sessionId: current,
          signal: controller.signal,
          ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
          ...(options.routeUrl === undefined ? {} : { routeUrl: options.routeUrl }),
        });
        backoff = 0;
        if (request !== null) {
          try {
            await routeRequest(current, request);
          } catch (error) {
            // A disabled tab type or a removed file must not kill the loop.
            options.onError?.(error);
          }
        } else {
          // Hold the floor only when the host answered without holding, so a
          // normal long poll is not delayed.
          const elapsed = Date.now() - startedAt;
          if (elapsed < minPollInterval) await sleep(minPollInterval - elapsed, stopped.signal);
        }
      } catch (error) {
        if (stopped.signal.aborted) return;
        // A session switch aborted this poll on purpose; re-poll immediately.
        if (controller.signal.aborted) continue;
        backoff = backoff === 0 ? retryDelay : Math.min(backoff * 2, maxRetryDelay);
        options.onError?.(error);
        await sleep(backoff, stopped.signal);
      } finally {
        stopped.signal.removeEventListener("abort", stopInFlight);
        if (inFlight === controller) inFlight = undefined;
      }
    }
  })();

  return () => {
    setStudioReadyHandler(undefined);
    if (typeof unsubscribe === "function") (unsubscribe as () => void)();
    stopped.abort();
  };
}
