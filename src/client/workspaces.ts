/**
 * Per-session registry of the live `StudioWorkspace`.
 *
 * `src/client/workspace.tsx` mounts one `StudioWorkspace` per sidebar session
 * and hands its handle here on mount; every agent open (`bio_open`) and stack
 * (`bio_add`) resolves its target through this module instead of through
 * `studios.ts`'s "newest studio" list. The two registries coexist on purpose:
 *
 * - `studios.ts` still tracks the per-file `<Studio>` panes (a file-tree click
 *   opens one), so a file-tree viewer keeps receiving `bio_add`s when no
 *   workspace is mounted.
 * - this registry owns the workspace's tabs. `addTab()` mints a MolStudio tab
 *   and resolves with its studio; the registry also mirrors `onTabReady`,
 *   `onTabClosed` and `onActiveStudioChange` so "the tab the user is looking
 *   at" is a first-class value.
 *
 * The first tab needs special handling. `StudioWorkspace` always starts with
 * one default tab (it refuses to close the last one), so an agent open would
 * otherwise leave a blank "Tab 1" beside the tab it just created. The first
 * {@link WorkspaceEntry.addTab} therefore closes that initial tab: the created
 * tab is already active, so the workspace ends up with exactly one tab per
 * open, titled with the object.
 *
 * Nothing here is React-specific: the entry is a plain object and the tests
 * drive it with a fake handle, so the tab-lifecycle rules are exercised without
 * a WebGL canvas.
 *
 * @module dsh-bioviewer/client/workspaces
 */
import type { StudioLike } from "./load";
import { latestStudio } from "./studios";

/** The tab identity a `StudioWorkspace` reports (a structural slice of `WorkspaceTabSpec`). */
export interface WorkspaceTabInfo {
  readonly id: string;
  readonly title: string;
}

/**
 * What {@link WorkspaceHandle.addTab} accepts (the id is minted by the workspace).
 *
 * `title` is required when a spec is passed at all: `StudioWorkspace`'s own
 * type is `Omit<WorkspaceTabSpec, "id">`, where a missing title would silently
 * fall back to "Tab N" — a tab the user cannot tell apart from a placeholder.
 */
export interface WorkspaceAddSpec {
  readonly title: string;
}

/**
 * The slice of `@molstudio/react`'s `StudioWorkspaceHandle` this plugin drives.
 *
 * `ready` resolves with the tab's `MolStudio` (typed as {@link StudioLike}: the
 * loader surface is all the plugin needs), and rejects when the tab is closed
 * or the workspace unmounts before its viewer exists.
 */
export interface WorkspaceHandle {
  addTab(spec?: WorkspaceAddSpec): { tab: WorkspaceTabInfo; ready: Promise<StudioLike> };
  closeTab(id: string): void;
}

/** One tab created through the registry. */
export interface WorkspaceAddResult {
  readonly tab: WorkspaceTabInfo;
  readonly studio: StudioLike;
}

/** The live workspace a session's agent requests land in. */
export interface WorkspaceEntry {
  readonly sessionId: string;
  /** Id of the tab `StudioWorkspace` seeded on mount (closed on the first add). */
  readonly initialTabId: string;
  /** The tab reported active, or `undefined` while none is. */
  readonly activeTabId: string | undefined;
  /** The active tab's studio once its viewer is ready, else `undefined`. */
  readonly studio: StudioLike | undefined;
  /** Add a tab and resolve once its studio exists. */
  addTab(spec?: WorkspaceAddSpec): Promise<WorkspaceAddResult>;
  /**
   * The studio an `bio_add` should target: the active one, waiting for its
   * viewer when it is still initializing.
   */
  activeStudio(): Promise<StudioLike>;
}

/** The callbacks `workspace.tsx` forwards from `<StudioWorkspace>`. */
export interface WorkspaceRegistration {
  readonly entry: WorkspaceEntry;
  /** `onTabReady(tab, studio)`. */
  tabReady(tab: WorkspaceTabInfo, studio: StudioLike): void;
  /** `onTabClosed(tab)`. */
  tabClosed(tab: WorkspaceTabInfo): void;
  /** `onActiveStudioChange(studio, tab)`. */
  activeChange(studio: StudioLike | null, tab: WorkspaceTabInfo | null): void;
  /** Report a non-fatal failure (a rejected load, a broken tab) to the UI. */
  reportError(error: unknown): void;
  /** Unregister and settle every waiter (the sidebar tab is gone). */
  dispose(): void;
}

export interface RegisterWorkspaceOptions {
  /** The id `initialTabs` gave the seeded tab, so the first add can close it. */
  readonly initialTabId: string;
  /** Non-fatal failures (`onError` from the workspace). */
  readonly onError?: (error: unknown) => void;
}

/** Why a pending tab or waiter gave up. */
const CLOSED_MESSAGE = "dsh-bioviewer: the BioViewer workspace was closed before the tab became ready.";

/** A promise plus its settle functions, with a rejection guard for unused waits. */
interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

/**
 * Create a deferred.
 *
 * The `catch` attached here is deliberate: `addTab()` stores a deferred that a
 * later close rejects even when nobody is awaiting it (the tab was closed after
 * the caller moved on), and an unhandled rejection would surface as a page
 * error. Awaiting the same promise still observes the rejection.
 */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  promise.catch(() => {});
  return { promise, resolve, reject };
}

/** Resolve function for a `waitForWorkspace` call. */
type WorkspaceWaiter = (entry: WorkspaceEntry | undefined) => void;

const bySession = new Map<string, WorkspaceRegistration>();
const waitersBySession = new Map<string, Set<WorkspaceWaiter>>();

/**
 * Register one live workspace and return the callbacks its component forwards.
 *
 * A second registration for the same session (React StrictMode's mount →
 * unmount → mount, or HMR) replaces the first: the earlier entry is disposed
 * first so no request can land in a workspace that is going away.
 */
export function registerWorkspace(
  sessionId: string,
  handle: WorkspaceHandle,
  options: RegisterWorkspaceOptions,
): WorkspaceRegistration {
  const previous = bySession.get(sessionId);
  if (previous !== undefined) {
    // Drop the mapping BEFORE disposing: `dispose()` settles this session's
    // `waitForWorkspace` callers with `undefined`, and a remount (StrictMode,
    // HMR, a tab re-key) must let the replacement settle them instead of
    // making an in-flight `bio_open` fall back for no reason.
    bySession.delete(sessionId);
    previous.dispose();
  }

  const initialTabId = options.initialTabId;
  /** Studios by tab id, for the window before `onActiveStudioChange` fires. */
  const studios = new Map<string, StudioLike>();
  /** Tabs whose viewer is still being created. */
  const pending = new Map<string, Deferred<StudioLike>>();
  /** The seeded tab's studio (resolved even after the tab is closed). */
  const first = deferred<StudioLike>();
  pending.set(initialTabId, first);

  let activeStudio: StudioLike | undefined;
  let activeTabId: string | undefined;
  let lastAdded: Promise<StudioLike> | undefined;
  let additions = 0;
  let closed = false;

  const settle = (tabId: string, studio: StudioLike): void => {
    studios.set(tabId, studio);
    pending.get(tabId)?.resolve(studio);
    pending.delete(tabId);
  };

  const entry: WorkspaceEntry = {
    sessionId,
    initialTabId,
    get activeTabId(): string | undefined {
      return activeTabId;
    },
    get studio(): StudioLike | undefined {
      return activeStudio;
    },

    async addTab(spec?: WorkspaceAddSpec): Promise<WorkspaceAddResult> {
      if (closed) throw new Error(CLOSED_MESSAGE);
      const created = handle.addTab(spec);
      // Track the new tab before awaiting, so an `activeStudio()` call that
      // races the viewer's creation waits for THIS tab instead of the seeded
      // one whose studio is about to be disposed.
      const createdReady = deferred<StudioLike>();
      pending.set(created.tab.id, createdReady);
      lastAdded = createdReady.promise;
      additions += 1;
      if (additions === 1) {
        // The seeded tab is empty and the created one is now active: close it so
        // the workspace holds exactly the tab the object asked for. The
        // workspace allows this because there are two tabs at this point.
        try {
          handle.closeTab(initialTabId);
        } catch (error) {
          options.onError?.(error);
        }
      }
      try {
        // Race the workspace's own promise with ours: a dispose must reject this
        // call even if the component never settles its `ready` (a tab unmounted
        // mid-creation is exactly that case), and settling "every pending addTab
        // waiter" is this registry's job, not the component's.
        const studio = await Promise.race([created.ready, createdReady.promise]);
        settle(created.tab.id, studio);
        return { tab: created.tab, studio };
      } catch (error) {
        pending.delete(created.tab.id);
        createdReady.reject(error);
        throw error;
      }
    },

    async activeStudio(): Promise<StudioLike> {
      if (activeStudio !== undefined) return activeStudio;
      if (activeTabId !== undefined) {
        const known = studios.get(activeTabId);
        if (known !== undefined) return known;
        const waiting = pending.get(activeTabId);
        if (waiting !== undefined) return waiting.promise;
      }
      if (lastAdded !== undefined) return lastAdded;
      return first.promise;
    },
  };

  const registration: WorkspaceRegistration = {
    entry,

    tabReady(tab, studio): void {
      if (closed) return;
      settle(tab.id, studio);
    },

    tabClosed(tab): void {
      studios.delete(tab.id);
      const waiting = pending.get(tab.id);
      if (waiting !== undefined) {
        pending.delete(tab.id);
        waiting.reject(new Error(`dsh-bioviewer: workspace tab "${tab.title}" was closed before its viewer was ready.`));
      }
      if (activeTabId === tab.id) {
        activeTabId = undefined;
        activeStudio = undefined;
      }
    },

    activeChange(studio, tab): void {
      if (closed) return;
      activeStudio = studio ?? undefined;
      activeTabId = tab?.id;
      // `onActiveStudioChange` can report a studio before `onTabReady` for the
      // same tab (the workspace bumps its revision when a viewer resolves).
      if (studio !== null && tab !== null) settle(tab.id, studio);
    },

    reportError(error): void {
      options.onError?.(error);
    },

    dispose(): void {
      if (closed) return;
      closed = true;
      const current = bySession.get(sessionId) === registration;
      if (current) bySession.delete(sessionId);
      const reason = new Error(CLOSED_MESSAGE);
      for (const waiting of pending.values()) waiting.reject(reason);
      pending.clear();
      studios.clear();
      activeStudio = undefined;
      activeTabId = undefined;
      lastAdded = undefined;
      // Only the workspace that owns the session slot can leave it without one;
      // a replaced registration hands its waiters to the replacement.
      if (!current) return;
      const waiters = waitersBySession.get(sessionId);
      if (waiters !== undefined) {
        waitersBySession.delete(sessionId);
        for (const waiter of waiters) waiter(undefined);
      }
    },
  };

  bySession.set(sessionId, registration);
  const waiters = waitersBySession.get(sessionId);
  if (waiters !== undefined) {
    waitersBySession.delete(sessionId);
    for (const waiter of waiters) waiter(entry);
  }
  return registration;
}

/** The live workspace for a session, if one is mounted. */
export function workspaceFor(sessionId: string): WorkspaceEntry | undefined {
  return bySession.get(sessionId)?.entry;
}

export interface WaitForWorkspaceOptions {
  /** How long to wait for the sidebar tab to mount. Defaults to 10 s. */
  readonly timeoutMs?: number;
  /** Abort the wait (the open loop stopping, a session switch). */
  readonly signal?: AbortSignal;
}

/**
 * Wait until a session's workspace tab registers itself.
 *
 * `bio_open` has no way to make the host render a tab synchronously:
 * `openTab()` only queues it, and the component mounts on the next paint. This
 * returns as soon as the workspace exists, and `undefined` on timeout or abort
 * so the caller can fall back to the per-file viewer instead of hanging.
 */
export function waitForWorkspace(
  sessionId: string,
  options: WaitForWorkspaceOptions = {},
): Promise<WorkspaceEntry | undefined> {
  const existing = workspaceFor(sessionId);
  if (existing !== undefined) return Promise.resolve(existing);
  if (options.signal?.aborted === true) return Promise.resolve(undefined);

  const timeoutMs = options.timeoutMs ?? 10_000;
  const signal = options.signal;
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (entry: WorkspaceEntry | undefined): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      const waiters = waitersBySession.get(sessionId);
      if (waiters !== undefined) {
        waiters.delete(waiter);
        if (waiters.size === 0) waitersBySession.delete(sessionId);
      }
      resolve(entry);
    };
    const onAbort = (): void => {
      finish(undefined);
    };
    const waiter: WorkspaceWaiter = (entry) => {
      finish(entry ?? undefined);
    };
    const waiters = waitersBySession.get(sessionId) ?? new Set<WorkspaceWaiter>();
    waiters.add(waiter);
    waitersBySession.set(sessionId, waiters);
    signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => finish(undefined), timeoutMs);
  });
}

/** The active workspace studio for a session, if its viewer is ready. */
export function activeWorkspaceStudio(sessionId: string): StudioLike | undefined {
  return workspaceFor(sessionId)?.studio;
}

/**
 * The studio `bio_measure` / `bio_align` should target.
 *
 * A workspace tab wins when one is mounted: it is what the user is looking at.
 * The per-file registry stays as the fallback so a file-tree viewer measured
 * from a session without a workspace keeps working.
 */
export function commandStudioFor(sessionId: string): StudioLike | undefined {
  return activeWorkspaceStudio(sessionId) ?? latestStudio(sessionId)?.studio;
}

/** Drop every registration and waiter. Tests call this between cases. */
export function resetWorkspaces(): void {
  for (const registration of [...bySession.values()]) registration.dispose();
  bySession.clear();
  for (const waiters of waitersBySession.values()) {
    for (const waiter of waiters) waiter(undefined);
  }
  waitersBySession.clear();
}
