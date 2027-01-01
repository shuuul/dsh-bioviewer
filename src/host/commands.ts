/**
 * The host-side registry behind `bio_measure` and `bio_align`.
 *
 * Unlike {@link OpenRegistry}, a command is a **question**: the tool parks a
 * request, the sidebar answers it over `POST /bioviewer/result`, and the tool
 * resolves with those numbers. That makes this class two mechanisms in one:
 *
 * - the delivery queue the client long-polls (`GET /bioviewer/command`), which
 *   is consume-once exactly like the open queue;
 * - a map of outstanding requests keyed by the host-minted id, so the result
 *   POST can settle the tool call whose request it answers.
 *
 * Two rules matter as much here as they do for opens:
 *
 * - **Never park forever.** A tool call is bounded by
 *   {@link COMMAND_WAIT_MS}; a late result is refused rather than leaked into
 *   the next call, and the pending entry is removed in a `finally`.
 * - **Never deliver to a dead poll.** A poll whose timeout or abort already
 *   fired is still listed until its `finally` runs a microtask later; handing
 *   it a command would report `delivered: true` for a question nobody receives,
 *   so a waiter that refuses the value is skipped.
 *
 * @module dsh-bioviewer/host/commands
 */
import {
  commandFailure,
  withCommandId,
  type CommandDraft,
  type CommandResult,
  type StudioCommand,
} from "../shared/commands";

/**
 * The tool's total budget for one command, in milliseconds.
 *
 * The client long-polls with a shorter hold (`COMMAND_HOLD_MS` in `./route.ts`,
 * 25 s), so a queued command can wait up to one hold before it is even picked
 * up, and the engine still has the rest of the minute to compute. The two
 * numbers are deliberately not equal: the poll hold must stay below a proxy's
 * idle timeout, while the tool budget must cover a real metrics run.
 */
export const COMMAND_WAIT_MS = 60_000;

/**
 * How long a request waits for the *first* poll of a session before it reports
 * `no-client` instead of burning the whole budget.
 *
 * A live loop parks a poll within milliseconds of the sidebar mounting and
 * re-parks it immediately after each answer, so 3 s is far longer than a
 * healthy round of the loop and far shorter than a user waiting on a closed
 * window. Once a session has polled at least once, this timer never applies:
 * a busy client (executing a previous command) is not a missing client.
 */
const NO_CLIENT_GRACE_MS = 3_000;

/**
 * Cap on one session's un-delivered command queue.
 *
 * Same reasoning as the open queue: a session whose sidebar is hidden must not
 * accumulate work for the host process's lifetime. Past the cap the OLDEST
 * queued commands are dropped, and their tool calls are settled with `busy`
 * rather than left to time out without an explanation.
 */
const QUEUE_MAX = 16;

/** How a pending request ended; only consulted when no result envelope arrived. */
type Outcome = "result" | "timeout" | "no-client" | "abort" | "dispose" | "busy";

/** One tool call waiting for its answer. */
interface Pending {
  readonly sessionId: string;
  readonly command: StudioCommand;
  /** Fulfilled by the first {@link Pending.settle} call. */
  readonly promise: Promise<CommandResult | null>;
  outcome: Outcome;
  /**
   * Settle the wait.
   *
   * @returns `true` when this call decided the outcome, `false` when the entry
   * had already been settled (a late result POST, for example).
   */
  settle(result: CommandResult | null): boolean;
}

/** One long poll parked on a session, plus its idempotent release. */
interface Waiter {
  settle(command: StudioCommand | null): boolean;
  readonly promise: Promise<StudioCommand | null>;
}

/** Build one waiter: a promise whose resolver is reachable exactly once. */
function createWaiter(): Waiter {
  let resolve: (command: StudioCommand | null) => void = () => {};
  const promise = new Promise<StudioCommand | null>((settle) => {
    resolve = settle;
  });
  let settled = false;
  return {
    promise,
    settle(command: StudioCommand | null): boolean {
      // Both the timeout and an abort can fire before the other: the first
      // outcome wins and the promise must not be resolved twice.
      if (settled) return false;
      settled = true;
      resolve(command);
      return true;
    },
  };
}

/** Build one pending request. */
function createPending(sessionId: string, command: StudioCommand): Pending {
  let resolve: (result: CommandResult | null) => void = () => {};
  const promise = new Promise<CommandResult | null>((settle) => {
    resolve = settle;
  });
  let settled = false;
  return {
    sessionId,
    command,
    promise,
    outcome: "timeout",
    settle(result: CommandResult | null): boolean {
      if (settled) return false;
      settled = true;
      resolve(result);
      return true;
    },
  };
}

/** A short human label for one command, used in the timeout message. */
function describeCommand(command: StudioCommand): string {
  switch (command.kind) {
    case "measure":
      return `measure (${command.metric})`;
    case "align":
      return `align (${command.reference})`;
    case "analyze":
      return `analyze (${command.metric})`;
    case "interactions":
      return `interactions (${command.target})`;
    case "fit":
      return `fit (${command.target} to ${command.volume})`;
    case "morph":
      return `morph (${command.from} to ${command.to})`;
    case "docking":
      return `docking (${command.receptor})`;
    case "crosslinks":
      return `crosslinks (${command.structure})`;
  }
}

/** What {@link CommandRegistry.enqueue} did with one command. */
export interface EnqueueOutcome {
  /** `true` when a parked poll took the command now. */
  readonly delivered: boolean;
  /** Commands evicted by the per-session cap, oldest first. */
  readonly dropped: readonly StudioCommand[];
}

/**
 * Per-session command delivery plus the outstanding-request table.
 *
 * `request` is the tool-facing half (queue, await, bound); `wait` is the
 * poll-facing half; `submit` connects a result POST back to its caller.
 */
export class CommandRegistry {
  private readonly queues = new Map<string, StudioCommand[]>();
  private readonly waiters = new Map<string, Waiter[]>();
  /** Outstanding tool calls, keyed by the host-minted command id. */
  private readonly pending = new Map<string, Pending>();
  /** Sessions that have parked at least one poll (they have a live client). */
  private readonly polled = new Set<string>();
  /**
   * When each session last polled, kept for the `no-client` message.
   *
   * `polled` answers "may this session still answer?"; this answers "who *is*
   * connected?" — the question that matters when the tool says nobody is. A
   * mismatch between the id the model's session carries and the id the sidebar
   * polls is silent otherwise: the host parks every request, and both sides
   * look healthy.
   */
  private readonly polledAt = new Map<string, number>();
  private sequence = 0;
  /** Set by {@link dispose}: every later call settles instead of leaking. */
  private disposed = false;

  /** Mint the next request id. Per-registry, so it is stable in tests. */
  /**
   * Describe the sessions a client is actually polling.
   *
   * Appended to the `no-client` failure so a support thread (or a model) can
   * see the id the sidebar uses instead of guessing why nothing arrives.
   */
  describeClients(now: number = Date.now()): string {
    if (this.polledAt.size === 0) return "No BioViewer client has polled this host yet.";
    const recent = [...this.polledAt.entries()]
      .sort((left, right) => right[1] - left[1])
      .slice(0, 3)
      .map(([id, at]) => `${id} (${Math.max(0, Math.round((now - at) / 1000))}s ago)`);
    return `Clients polling this host: ${recent.join(", ")}.`;
  }

  mintId(): string {
    this.sequence += 1;
    return `command-${this.sequence}`;
  }

  /**
   * Queue one command for a session, delivering it immediately when a poll is
   * already parked.
   */
  enqueue(sessionId: string, command: StudioCommand): EnqueueOutcome {
    if (this.disposed) return { delivered: false, dropped: [] };
    const parked = this.waiters.get(sessionId);
    if (parked !== undefined) {
      while (parked.length > 0) {
        const waiter = parked.shift();
        if (waiter === undefined) break;
        if (waiter.settle(command)) {
          if (parked.length === 0) this.waiters.delete(sessionId);
          return { delivered: true, dropped: [] };
        }
      }
      this.waiters.delete(sessionId);
    }
    const queue = this.queues.get(sessionId) ?? [];
    queue.push(command);
    // Bounded per-session queue: drop the OLDEST pending commands past the cap.
    const dropped = queue.length > QUEUE_MAX ? queue.splice(0, queue.length - QUEUE_MAX) : [];
    if (queue.length === 0) this.queues.delete(sessionId);
    else this.queues.set(sessionId, queue);
    return { delivered: false, dropped };
  }

  /**
   * Park one poll until a command is queued, the hold expires, or the client
   * disconnects.
   *
   * @returns the command, or `null` on timeout/abort/disposal.
   */
  async wait(
    sessionId: string,
    options: { signal: AbortSignal; timeoutMs: number },
  ): Promise<StudioCommand | null> {
    // Mark presence before anything can fail: a poll is the only proof that a
    // client is listening, and `request` uses it to tell "closed window" apart
    // from "slow engine".
    this.polled.add(sessionId);
    this.polledAt.set(sessionId, Date.now());
    const queued = this.dequeue(sessionId);
    if (queued !== undefined) return queued;
    if (this.disposed || options.signal.aborted) return null;

    const waiter = createWaiter();
    const parked = this.waiters.get(sessionId) ?? [];
    parked.push(waiter);
    this.waiters.set(sessionId, parked);

    // `setTimeout` clamps a negative delay to 0: "no hold at all" answers from
    // the queue or not at all.
    const timer = setTimeout(() => {
      waiter.settle(null);
    }, Math.max(0, options.timeoutMs));
    const onAbort = (): void => {
      waiter.settle(null);
    };
    options.signal.addEventListener("abort", onAbort, { once: true });
    try {
      return await waiter.promise;
    } finally {
      clearTimeout(timer);
      options.signal.removeEventListener("abort", onAbort);
      this.forget(sessionId, waiter);
    }
  }

  /**
   * Queue a command and wait for the client's answer.
   *
   * The error is always a {@link CommandResult} failure envelope rather than a
   * rejection: the tool turns it into one readable message, and every outcome
   * (result, timeout, no client, abort, unload, queue overflow) leaves this
   * method through the same path.
   */
  async request(
    sessionId: string,
    draft: CommandDraft,
    options: { signal: AbortSignal; timeoutMs?: number },
  ): Promise<CommandResult> {
    const timeoutMs = options.timeoutMs ?? COMMAND_WAIT_MS;
    const command = withCommandId(draft, this.mintId());
    if (this.disposed) {
      return commandFailure(command.id, "aborted", "dsh-bioviewer was unloaded before the command ran.");
    }
    if (options.signal.aborted) {
      return commandFailure(command.id, "aborted", "The tool call was cancelled before it reached the BioViewer.");
    }

    const pending = createPending(sessionId, command);
    this.pending.set(command.id, pending);
    const { delivered, dropped } = this.enqueue(sessionId, command);
    for (const lost of dropped) {
      const evicted = this.pending.get(lost.id);
      if (evicted === undefined) continue;
      evicted.outcome = "busy";
      evicted.settle(
        commandFailure(
          lost.id,
          "busy",
          `The BioViewer already has ${QUEUE_MAX} analysis requests queued; this one was dropped. Try again once it has answered them.`,
        ),
      );
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    let grace: ReturnType<typeof setTimeout> | undefined;
    // A session that has never polled is a closed window, not a busy engine:
    // fail inside the grace period instead of holding the tool for a minute.
    // The grace follows a short test budget down so a unit test does not have
    // to wait three seconds to see the `no-client` path.
    if (!delivered && !this.polled.has(sessionId)) {
      const graceMs = Math.min(NO_CLIENT_GRACE_MS, Math.max(1, Math.floor(timeoutMs / 4)));
      grace = setTimeout(
        () => {
          if (this.polled.has(sessionId)) return;
          pending.outcome = "no-client";
          pending.settle(null);
        },
        graceMs,
      );
    }
    timer = setTimeout(() => {
      pending.outcome = "timeout";
      pending.settle(null);
    }, timeoutMs);
    const onAbort = (): void => {
      pending.outcome = "abort";
      pending.settle(null);
    };
    options.signal.addEventListener("abort", onAbort, { once: true });

    try {
      const result = await pending.promise;
      if (result !== null) return result;
      switch (pending.outcome) {
        case "no-client":
          return commandFailure(
            command.id,
            "no-client",
            `No BioViewer client is connected to this session. Open the session sidebar (and a BioViewer tab) and call again. ${this.describeClients()}`,
          );
        case "abort":
          return commandFailure(
            command.id,
            "aborted",
            "The tool call was cancelled before the BioViewer answered.",
          );
        case "dispose":
          return commandFailure(
            command.id,
            "aborted",
            "dsh-bioviewer was unloaded before the BioViewer answered.",
          );
        case "result":
        case "timeout":
        case "busy":
        default:
          return commandFailure(
            command.id,
            "timeout",
            `The BioViewer client did not answer the ${describeCommand(command)} request within ${timeoutMs} ms.`,
          );
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (grace !== undefined) clearTimeout(grace);
      options.signal.removeEventListener("abort", onAbort);
      this.pending.delete(command.id);
    }
  }

  /**
   * Resolve one tool call with a result POST.
   *
   * @returns `true` when a waiting tool took the result; `false` for an unknown
   * id, a duplicate POST, a session mismatch, or a call that already timed out.
   * `false` is answered to the client as `accepted: false` rather than an HTTP
   * error: a late result is a race, not a malformed request.
   */
  submit(sessionId: string, result: CommandResult): boolean {
    const pending = this.pending.get(result.id);
    if (pending === undefined || pending.sessionId !== sessionId) return false;
    pending.outcome = "result";
    return pending.settle(result);
  }

  /** Whether a poll is parked for this session right now. */
  hasWaiter(sessionId: string): boolean {
    const parked = this.waiters.get(sessionId);
    return parked !== undefined && parked.length > 0;
  }

  /** Outstanding tool calls. Tests use this to prove nothing leaks. */
  pendingCount(): number {
    return this.pending.size;
  }

  /**
   * Release every parked poll and settle every waiting tool call.
   *
   * A parked poll resolves `null` so its response finishes; a pending tool call
   * resolves an `aborted` failure so no caller outlives the plugin fiber.
   */
  dispose(): void {
    this.disposed = true;
    this.queues.clear();
    for (const pending of [...this.pending.values()]) {
      pending.outcome = "dispose";
      pending.settle(null);
    }
    this.pending.clear();
    for (const parked of this.waiters.values()) {
      for (const waiter of parked) waiter.settle(null);
    }
    this.waiters.clear();
  }

  /** Take the oldest queued command for a session, if any. */
  private dequeue(sessionId: string): StudioCommand | undefined {
    const queue = this.queues.get(sessionId);
    if (queue === undefined) return undefined;
    const next = queue.shift();
    if (queue.length === 0) this.queues.delete(sessionId);
    return next;
  }

  /** Drop one waiter, wherever it currently sits in the session's list. */
  private forget(sessionId: string, waiter: Waiter): void {
    const parked = this.waiters.get(sessionId);
    if (parked === undefined) return;
    const at = parked.indexOf(waiter);
    if (at !== -1) parked.splice(at, 1);
    if (parked.length === 0) this.waiters.delete(sessionId);
  }
}
