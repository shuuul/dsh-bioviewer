/**
 * The analysis round trip: wire contract, host queue, tool definitions, client
 * executor and the client poll loop.
 *
 * The failure modes this file pins are the silent ones:
 *
 * - a waiter whose timeout/abort already fired but whose `finally` has not run
 *   yet must still take a command — reporting `delivered: true` for a question
 *   nobody receives would make the tool time out with no explanation;
 * - a pending request must never outlive its call (a late result POST is
 *   refused, `pendingCount()` returns to zero);
 * - the two tool definitions must survive the host's `assertSupportedJsonSchema`
 *   check, which a fake ctx cannot observe;
 * - the executor must project engine results into small plain JSON (a blind
 *   `JSON.stringify` of a `Float32Array` is a huge object keyed by index).
 */

import { afterEach, describe, expect, test } from "bun:test";
import type { Context } from "@deepseek-ai/cordis";
import { assertSupportedJsonSchema } from "@deepseek-ai/dsh-tools";
import type {
  ComparisonMetricsResult,
  GeometryMetricsResult,
  HalfMapFscResult,
  MapModelMetricsResult,
  PredictionMetricsResult,
  SuperpositionResult,
  TrajectoryAnalysisResult,
} from "@molstudio/core";
import {
  executeCommand,
  pollCommand,
  startAgentCommands,
  submitCommandResult,
  type CommandStudio,
} from "../src/client/agent-commands";
import { registerStudio, resetStudios } from "../src/client/studios";
import type { StudioLike, StudioObjectSummary } from "../src/client/load";
import { COMMAND_WAIT_MS, CommandRegistry } from "../src/host/commands";
import {
  BIO_ALIGN_TOOL,
  BIO_ANALYZE_TOOL,
  BIO_CROSSLINKS_TOOL,
  BIO_DOCKING_TOOL,
  BIO_FIT_TOOL,
  BIO_INTERACTIONS_TOOL,
  BIO_MEASURE_TOOL,
  BIO_MORPH_TOOL,
  registerAnalysisTools,
} from "../src/host/tool";
import {
  commandFailure,
  commandSuccess,
  MEASURE_METRICS,
  MEASURE_REQUIREMENTS,
  parseCommand,
  parseCommandResult,
  parseCommandSubmission,
  type AlignCommand,
  type CommandResult,
  type MeasureCommand,
  type StudioCommand,
} from "../src/shared/commands";

// ── wire contract ──────────────────────────────────────────────────────────

const MEASURE: MeasureCommand = {
  kind: "measure",
  id: "command-1",
  metric: "qscore",
  labels: ["1abc.pdb", "map.mrc"],
};

const ALIGN: AlignCommand = {
  kind: "align",
  id: "command-2",
  reference: "1abc.pdb",
  mobiles: ["2xyz.pdb"],
  method: "us-align",
};

describe("parseCommand", () => {
  test("accepts the two command kinds", () => {
    expect(parseCommand(MEASURE)).toEqual(MEASURE);
    expect(parseCommand(ALIGN)).toEqual(ALIGN);
    expect(parseCommand({ ...ALIGN, method: undefined })).toEqual({
      kind: "align",
      id: "command-2",
      reference: "1abc.pdb",
      mobiles: ["2xyz.pdb"],
    });
  });

  test("requires the host-minted id", () => {
    expect(parseCommand({ ...MEASURE, id: "" })).toBeUndefined();
    expect(parseCommand({ ...MEASURE, id: 3 })).toBeUndefined();
    expect(parseCommand({ ...ALIGN, id: undefined })).toBeUndefined();
  });

  test("rejects an unknown kind, metric or method", () => {
    expect(parseCommand({ ...MEASURE, kind: "export" })).toBeUndefined();
    expect(parseCommand({ ...MEASURE, metric: "rmsd" })).toBeUndefined();
    expect(parseCommand({ ...ALIGN, method: "magic" })).toBeUndefined();
  });

  test("enforces each metric's exact label count", () => {
    expect(parseCommand({ ...MEASURE, labels: ["1abc.pdb"] })).toBeUndefined();
    expect(parseCommand({ ...MEASURE, labels: ["1abc.pdb", "map.mrc", "extra.mrc"] })).toBeUndefined();
    expect(
      parseCommand({ kind: "measure", id: "c", metric: "geometry", labels: ["1abc.pdb"] }),
    ).toMatchObject({ metric: "geometry" });
    expect(
      parseCommand({ kind: "measure", id: "c", metric: "trajectory", labels: ["traj"] }),
    ).toMatchObject({ metric: "trajectory", labels: ["traj"] });
    expect(
      parseCommand({ kind: "measure", id: "c", metric: "trajectory", labels: ["traj", "extra"] }),
    ).toBeUndefined();
  });

  test("rejects empty, duplicate and oversized label lists", () => {
    expect(parseCommand({ ...MEASURE, labels: ["", "map.mrc"] })).toBeUndefined();
    expect(
      parseCommand({ kind: "measure", id: "c", metric: "dockq", labels: ["a", "a"] }),
    ).toBeUndefined();
    // Case-insensitive too: the client resolves labels that way, so two spellings
    // would otherwise reach the same object and DockQ would compare it to itself.
    expect(
      parseCommand({ kind: "measure", id: "c", metric: "dockq", labels: ["A", "a"] }),
    ).toBeUndefined();
    expect(
      parseCommand({ kind: "align", id: "c", reference: "a", mobiles: ["A"] }),
    ).toBeUndefined();
    const many = Array.from({ length: 9 }, (_, index) => `m${index}`);
    expect(parseCommand({ ...ALIGN, mobiles: many })).toBeUndefined();
  });

  test("rejects an alignment onto itself or a duplicate mobile", () => {
    expect(parseCommand({ ...ALIGN, mobiles: ["1abc.pdb"] })).toBeUndefined();
    expect(parseCommand({ ...ALIGN, mobiles: ["2xyz.pdb", "2xyz.pdb"] })).toBeUndefined();
    expect(parseCommand({ ...ALIGN, mobiles: [] })).toBeUndefined();
  });

  test("every metric has a requirement table with matching roles", () => {
    for (const metric of MEASURE_METRICS) {
      const requirement = MEASURE_REQUIREMENTS[metric];
      expect(requirement.kinds.length).toBeGreaterThan(0);
      expect(requirement.roles).toHaveLength(requirement.kinds.length);
    }
    expect(Object.keys(MEASURE_REQUIREMENTS).sort()).toEqual([...MEASURE_METRICS].sort());
  });
});

describe("parseCommandResult / parseCommandSubmission", () => {
  test("accepts a success and a failure envelope", () => {
    const success = commandSuccess("c1", { values: { qScoreMean: 0.7, nullish: null } });
    expect(parseCommandResult(success)).toEqual(success);
    const failure = commandFailure("c2", "unknown-label", "no such object");
    expect(parseCommandResult(failure)).toEqual(failure);
  });

  test("rejects a malformed id, payload or error", () => {
    expect(parseCommandResult({ id: "", ok: true, payload: {} })).toBeUndefined();
    expect(parseCommandResult({ id: "c", ok: true, payload: [] })).toBeUndefined();
    expect(parseCommandResult({ id: "c", ok: true, payload: { n: Number.NaN } })).toBeUndefined();
    expect(parseCommandResult({ id: "c", ok: false, error: { code: "made-up", message: "x" } })).toBeUndefined();
    expect(parseCommandResult({ id: "c", ok: false, error: { code: "timeout", message: "" } })).toBeUndefined();
  });

  test("parses the POST body only when the session and result are both present", () => {
    const result = commandSuccess("c1", { values: {} });
    expect(parseCommandSubmission({ sessionId: "s1", result })).toEqual({ sessionId: "s1", result });
    expect(parseCommandSubmission({ sessionId: "", result })).toBeUndefined();
    expect(parseCommandSubmission({ sessionId: "s1", result: { id: "c1", ok: true } })).toBeUndefined();
  });
});

// ── host command registry ──────────────────────────────────────────────────

const live = (): AbortSignal => new AbortController().signal;

function draft(metric: MeasureCommand["metric"] = "geometry"): Omit<MeasureCommand, "id"> {
  return { kind: "measure", metric, labels: ["1abc.pdb"] };
}

describe("CommandRegistry delivery", () => {
  test("hands a queued command to the next poll, exactly once", async () => {
    const registry = new CommandRegistry();
    const command: StudioCommand = { ...MEASURE, id: registry.mintId() };
    expect(registry.enqueue("s1", command)).toEqual({ delivered: false, dropped: [] });
    expect(await registry.wait("s1", { signal: live(), timeoutMs: 1_000 })).toEqual(command);
    // Consume-once: the same command must not reach a second poll.
    expect(await registry.wait("s1", { signal: live(), timeoutMs: 0 })).toBeNull();
  });

  test("reports delivered:true only when a poll is already parked", async () => {
    const registry = new CommandRegistry();
    const parked = registry.wait("s1", { signal: live(), timeoutMs: 1_000 });
    expect(registry.hasWaiter("s1")).toBe(true);
    const first: StudioCommand = { ...MEASURE, id: registry.mintId() };
    expect(registry.enqueue("s1", first).delivered).toBe(true);
    expect(await parked).toEqual(first);
    expect(registry.hasWaiter("s1")).toBe(false);

    // With no poll parked the same call is queued instead.
    const second: StudioCommand = { ...ALIGN, id: registry.mintId() };
    expect(registry.enqueue("s1", second).delivered).toBe(false);
    expect(await registry.wait("s1", { signal: live(), timeoutMs: 0 })).toEqual(second);
  });

  test("keeps sessions and kinds apart", async () => {
    const registry = new CommandRegistry();
    const parked = registry.wait("s1", { signal: live(), timeoutMs: 1_000 });
    expect(registry.enqueue("s2", { ...MEASURE, id: "x" }).delivered).toBe(false);
    expect(registry.enqueue("s1", { ...MEASURE, id: "y" }).delivered).toBe(true);
    expect(await parked).toMatchObject({ id: "y", kind: "measure" });
  });

  test("never hands a command to a waiter that already gave up", async () => {
    // The race: abort settles the waiter synchronously, but the waiter is only
    // unlisted by its `finally` a microtask later. An enqueue in that window
    // must not report the command as delivered — the tool would then wait for
    // an answer nobody is computing.
    const registry = new CommandRegistry();
    const controller = new AbortController();
    const parked = registry.wait("s1", { signal: controller.signal, timeoutMs: 1_000 });
    controller.abort();
    const command: StudioCommand = { ...MEASURE, id: registry.mintId() };
    expect(registry.enqueue("s1", command)).toEqual({ delivered: false, dropped: [] });
    expect(await parked).toBeNull();
    expect(await registry.wait("s1", { signal: live(), timeoutMs: 0 })).toEqual(command);
  });

  test("an already-aborted poll never parks", async () => {
    const registry = new CommandRegistry();
    const controller = new AbortController();
    controller.abort();
    expect(await registry.wait("s1", { signal: controller.signal, timeoutMs: 1_000 })).toBeNull();
    expect(registry.hasWaiter("s1")).toBe(false);
  });
});

describe("CommandRegistry request / result pairing", () => {
  test("resolves the waiting tool call from a submitted result", async () => {
    const registry = new CommandRegistry();
    const pending = registry.request("s1", draft(), { signal: live(), timeoutMs: 2_000 });
    const command = await registry.wait("s1", { signal: live(), timeoutMs: 1_000 });
    expect(command).not.toBeNull();

    const result = commandSuccess(command!.id, { values: { molprobityScore: 1.4 } });
    expect(registry.submit("s1", result)).toBe(true);
    expect(await pending).toEqual(result);
    expect(registry.pendingCount()).toBe(0);
    // A duplicate POST for the same id is refused, not delivered twice.
    expect(registry.submit("s1", result)).toBe(false);
  });

  test("refuses a result for another session or an unknown id", async () => {
    const registry = new CommandRegistry();
    const pending = registry.request("s1", draft(), { signal: live(), timeoutMs: 2_000 });
    const command = await registry.wait("s1", { signal: live(), timeoutMs: 1_000 });
    const result = commandSuccess(command!.id, {});

    expect(registry.submit("s2", result)).toBe(false);
    expect(registry.submit("s1", commandSuccess("command-404", {}))).toBe(false);
    expect(registry.submit("s1", result)).toBe(true);
    await pending;
  });

  test("times out with a deterministic error and leaks no pending entry", async () => {
    const registry = new CommandRegistry();
    // Park a poll first: the session then counts as connected, so the outcome
    // is a timeout rather than a no-client.
    const parked = registry.wait("s1", { signal: live(), timeoutMs: 1_000 });
    const pending = registry.request("s1", draft(), { signal: live(), timeoutMs: 20 });
    const command = await parked;
    expect(command).not.toBeNull();

    const result = await pending;
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a failure");
    expect(result.error.code).toBe("timeout");
    expect(result.error.message).toContain("geometry");
    expect(result.error.message).toContain("20 ms");
    expect(registry.pendingCount()).toBe(0);
    // The late result is refused; it must not settle a later call.
    expect(registry.submit("s1", commandSuccess(command!.id, {}))).toBe(false);
  });

  test("reports no-client quickly when the session never polled", async () => {
    const registry = new CommandRegistry();
    const startedAt = Date.now();
    const result = await registry.request("s1", draft(), { signal: live(), timeoutMs: 80 });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a failure");
    expect(result.error.code).toBe("no-client");
    expect(result.error.message).toContain("No BioViewer client");
    expect(Date.now() - startedAt).toBeLessThan(COMMAND_WAIT_MS);
    expect(registry.pendingCount()).toBe(0);
  });

  test("reports an aborted tool call", async () => {
    const registry = new CommandRegistry();
    const result = await registry.request("s1", draft(), {
      signal: AbortSignal.abort(),
      timeoutMs: 1_000,
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a failure");
    expect(result.error.code).toBe("aborted");
    expect(registry.pendingCount()).toBe(0);
  });

  test("bounds the per-session queue and settles the evicted calls", async () => {
    const registry = new CommandRegistry();
    const pending: Promise<CommandResult>[] = [];
    for (let index = 0; index < 17; index += 1) {
      pending.push(registry.request("s1", draft(), { signal: live(), timeoutMs: 5_000 }));
    }
    const first = await pending[0]!;
    expect(first.ok).toBe(false);
    if (first.ok) throw new Error("expected a failure");
    expect(first.error.code).toBe("busy");
    expect(registry.pendingCount()).toBe(16);

    registry.dispose();
    const rest = await Promise.all(pending.slice(1));
    for (const result of rest) {
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error("expected a failure");
      expect(result.error.code).toBe("aborted");
    }
    expect(registry.pendingCount()).toBe(0);
  });

  test("dispose settles parked polls and waiting calls", async () => {
    const registry = new CommandRegistry();
    // Two sessions on purpose: a request is delivered to a parked poll at once,
    // so one session cannot hold both a waiter and an unanswered call.
    const parked = registry.wait("s1", { signal: live(), timeoutMs: 60_000 });
    const pending = registry.request("s2", draft(), { signal: live(), timeoutMs: 60_000 });
    registry.dispose();
    expect(await parked).toBeNull();
    const result = await pending;
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a failure");
    expect(result.error.code).toBe("aborted");
    expect(registry.pendingCount()).toBe(0);
    // A disposed registry refuses new work instead of leaking it.
    const after = await registry.request("s1", draft(), { signal: live(), timeoutMs: 10 });
    expect(after.ok).toBe(false);
    if (after.ok) throw new Error("expected a failure");
    expect(after.error.code).toBe("aborted");
  });
});

// ── tool definitions ───────────────────────────────────────────────────────

interface CapturedDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: {
    readonly type?: string;
    readonly properties?: Record<string, { type?: string; enum?: unknown[]; items?: { type?: string } }>;
    readonly required?: string[];
  };
  readonly output: { readonly schema: unknown; render(args: unknown, value: unknown): Array<{ type: string; text: string }> };
  execute(args: Record<string, unknown>, exec: unknown): Promise<Record<string, unknown>>;
}

function fakeToolHost(): { ctx: Context; definitions: CapturedDefinition[] } {
  const definitions: CapturedDefinition[] = [];
  const ctx = {
    logger: { info: () => {}, warn: () => {} },
    get: (name: string) =>
      name === "tools"
        ? {
            register: (definition: CapturedDefinition) => {
              definitions.push(definition);
              return () => {};
            },
          }
        : undefined,
  };
  return { ctx: ctx as unknown as Context, definitions };
}

/** A `ToolRunContext` stand-in: only `signal` and `agent.session` are read. */
function fakeExec(options: { sessionId?: string; signal?: AbortSignal } = {}): unknown {
  return {
    signal: options.signal ?? new AbortController().signal,
    agent: { session: { id: options.sessionId ?? "s1", header: {} } },
  };
}

describe("analysis tool definitions", () => {
  test("both definitions satisfy the host's enforced JSON-Schema subset", () => {
    const host = fakeToolHost();
    registerAnalysisTools(host.ctx, new CommandRegistry());
    expect(host.definitions.map((definition) => definition.name).sort()).toEqual(
      [
        BIO_ALIGN_TOOL,
        BIO_ANALYZE_TOOL,
        BIO_CROSSLINKS_TOOL,
        BIO_DOCKING_TOOL,
        BIO_FIT_TOOL,
        BIO_INTERACTIONS_TOOL,
        BIO_MEASURE_TOOL,
        BIO_MORPH_TOOL,
      ].sort(),
    );
    for (const definition of host.definitions) {
      expect(() => assertSupportedJsonSchema(definition.output.schema)).not.toThrow();
    }
  });

  test("the measure schema declares the metric enum and a labels array", () => {
    const host = fakeToolHost();
    registerAnalysisTools(host.ctx, new CommandRegistry());
    const measure = host.definitions.find((definition) => definition.name === BIO_MEASURE_TOOL)!;
    expect(measure.parameters.required?.sort()).toEqual(["labels", "metric"]);
    expect(measure.parameters.properties?.["metric"]?.enum).toEqual([...MEASURE_METRICS]);
    expect(measure.parameters.properties?.["labels"]?.type).toBe("array");
    expect(measure.parameters.properties?.["labels"]?.items?.type).toBe("string");
    expect(measure.description).toContain("qscore");
    expect(measure.description).toContain("trajectory");
    expect(measure.description).toContain("pairwise");
    expect(measure.description).toContain("bio_add");
    expect(measure.description).toContain("does not change the view");
  });

  test("the align schema declares reference, mobiles and the method enum", () => {
    const host = fakeToolHost();
    registerAnalysisTools(host.ctx, new CommandRegistry());
    const align = host.definitions.find((definition) => definition.name === BIO_ALIGN_TOOL)!;
    expect(align.parameters.required?.sort()).toEqual(["mobiles", "reference"]);
    expect(align.parameters.properties?.["mobiles"]?.type).toBe("array");
    expect(align.parameters.properties?.["method"]?.enum).toEqual(["us-align", "tm-align", "sequence"]);
    expect(align.description).toContain("RMSD");
    expect(align.description).toContain("superposition");
  });

  test("bio_measure queues an exact label count and returns the engine payload", async () => {
    const registry = new CommandRegistry();
    const host = fakeToolHost();
    registerAnalysisTools(host.ctx, registry);
    const measure = host.definitions.find((definition) => definition.name === BIO_MEASURE_TOOL)!;

    const pending = measure.execute(
      { metric: "qscore", labels: ["1abc.pdb", "map.mrc"] },
      fakeExec(),
    );
    const command = await registry.wait("s1", { signal: live(), timeoutMs: 1_000 });
    expect(command).toMatchObject({ kind: "measure", metric: "qscore", labels: ["1abc.pdb", "map.mrc"] });
    const payload = { objects: [{ role: "structure", label: "1abc.pdb" }], values: { qScoreMean: 0.71 } };
    expect(registry.submit("s1", commandSuccess(command!.id, payload))).toBe(true);

    const value = await pending;
    expect(value).toEqual({ metric: "qscore", objects: payload.objects, values: payload.values });
    expect(measure.output.render({}, value)[0]?.text).toContain("qScoreMean");
  });

  test("bio_align sends the method and reports the payload", async () => {
    const registry = new CommandRegistry();
    const host = fakeToolHost();
    registerAnalysisTools(host.ctx, registry);
    const align = host.definitions.find((definition) => definition.name === BIO_ALIGN_TOOL)!;

    const pending = align.execute(
      { reference: "1abc.pdb", mobiles: ["2xyz.pdb"], method: "tm-align" },
      fakeExec(),
    );
    const command = await registry.wait("s1", { signal: live(), timeoutMs: 1_000 });
    expect(command).toMatchObject({ kind: "align", reference: "1abc.pdb", mobiles: ["2xyz.pdb"], method: "tm-align" });
    const results = [{ mobile: "2xyz.pdb", rmsd: 1.2 }];
    expect(registry.submit("s1", commandSuccess(command!.id, { results }))).toBe(true);

    expect(await pending).toEqual({
      method: "tm-align",
      reference: "1abc.pdb",
      mobiles: ["2xyz.pdb"],
      results,
    });
  });

  test("bio_analyze queues its metric/labels and returns objects and values", async () => {
    const registry = new CommandRegistry();
    const host = fakeToolHost();
    registerAnalysisTools(host.ctx, registry);
    const analyze = host.definitions.find((definition) => definition.name === BIO_ANALYZE_TOOL)!;

    const pending = analyze.execute({ metric: "volume", labels: ["map.mrc"] }, fakeExec());
    const command = await registry.wait("s1", { signal: live(), timeoutMs: 1_000 });
    expect(command).toMatchObject({ kind: "analyze", metric: "volume", labels: ["map.mrc"] });
    const payload = { objects: [{ role: "volume", label: "map.mrc" }], values: { volumeA3: 10 } };
    expect(registry.submit("s1", commandSuccess(command!.id, payload))).toBe(true);
    expect(await pending).toEqual({ metric: "volume", objects: payload.objects, values: payload.values });
    await expect(analyze.execute({ metric: "volume", labels: [] }, fakeExec())).rejects.toThrow(
      /metric "volume" needs exactly 1 non-empty label/,
    );
  });

  test("a failed result becomes one readable tool error", async () => {
    const registry = new CommandRegistry();
    const host = fakeToolHost();
    registerAnalysisTools(host.ctx, registry);
    const measure = host.definitions.find((definition) => definition.name === BIO_MEASURE_TOOL)!;

    const pending = measure.execute({ metric: "geometry", labels: ["1abc.pdb"] }, fakeExec());
    const command = await registry.wait("s1", { signal: live(), timeoutMs: 1_000 });
    registry.submit("s1", commandFailure(command!.id, "engine-error", "metrics engine unavailable"));

    await expect(pending).rejects.toThrow(
      "bio_measure (geometry) failed [engine-error]: metrics engine unavailable",
    );
  });

  test("rejects an impossible call before queueing anything", async () => {
    const registry = new CommandRegistry();
    const host = fakeToolHost();
    registerAnalysisTools(host.ctx, registry);
    const measure = host.definitions.find((definition) => definition.name === BIO_MEASURE_TOOL)!;
    const align = host.definitions.find((definition) => definition.name === BIO_ALIGN_TOOL)!;

    await expect(measure.execute({ metric: "qscore", labels: ["1abc.pdb"] }, fakeExec())).rejects.toThrow(
      'metric "qscore" needs exactly 2',
    );
    await expect(
      measure.execute({ metric: "dockq", labels: ["a", "a"] }, fakeExec()),
    ).rejects.toThrow("must name different objects");
    await expect(
      measure.execute({ metric: "dockq", labels: ["A", "a"] }, fakeExec()),
    ).rejects.toThrow("must name different objects");
    await expect(
      align.execute({ reference: "a", mobiles: ["a"] }, fakeExec()),
    ).rejects.toThrow("reference cannot also be a mobile");
    await expect(
      align.execute({ reference: "a", mobiles: [] }, fakeExec()),
    ).rejects.toThrow("at least one mobile");
    expect(registry.pendingCount()).toBe(0);
  });

  test("an aborted call does not queue an analysis command", async () => {
    const registry = new CommandRegistry();
    const host = fakeToolHost();
    registerAnalysisTools(host.ctx, registry);
    const measure = host.definitions.find((definition) => definition.name === BIO_MEASURE_TOOL)!;

    await expect(
      measure.execute(
        { metric: "geometry", labels: ["1abc.pdb"] },
        fakeExec({ signal: AbortSignal.abort() }),
      ),
    ).rejects.toThrow();
    expect(registry.pendingCount()).toBe(0);
  });
});

// ── client executor against a fake studio ──────────────────────────────────

const object = (id: string, label: string, kind: string): StudioObjectSummary => ({ id, label, kind });

const MAP_RESULT = {
  structureId: "s1",
  volumeId: "v1",
  resolution: 3.1,
  contourLevel: 0.5,
  hydrogenMode: "explicit",
  qScoreMean: 0.71,
  qScoreMedian: 0.74,
  ccMask: 0.82,
  ccBox: 0.79,
  ccVolume: 0.61,
  ccPeaks: 0.4,
  ccMainChain: 0.85,
  ccSideChain: 0.55,
  atomInclusion: 0.93,
  perChainInclusion: [{ chain: "A", inclusion: 0.93 }],
  emringerScore: 0.5,
  emringerScannedResidues: 10,
  flashvesper: null,
  fsc: null,
  perResidueQ: new Float32Array([0.7]),
  perResidueSmoc: new Float32Array([0.6]),
  perResidueLocalCc: new Float32Array([0.8]),
  residues: [],
} as unknown as MapModelMetricsResult;

const COMPARISON_RESULT = {
  referenceId: "s1",
  mobileId: "s2",
  alignedResidues: 128,
  caRmsd: 1.42,
  backboneRmsd: 1.5,
  heavyAtomRmsd: 1.7,
  allAtomRmsd: 1.9,
  gdtTs: 0.81,
  gdtHa: 0.72,
  maxSub: 0.9,
  gdtP05: 0.2,
  gdtP1: 0.4,
  gdtP2: 0.6,
  gdtP4: 0.75,
  gdtP8: 0.85,
  lddtCa: 0.88,
  lddtAllAtom: 0.8,
  oligoLddt: null,
  dockq: 0.63,
  dockqInterfaces: [
    {
      refChainA: "A",
      refChainB: "B",
      mobChainA: "A",
      mobChainB: "B",
      fnat: 0.8,
      fnonnat: 0.1,
      irmsd: 1.1,
      lrmsd: 3.2,
      dockq: 0.63,
      capriClass: "medium",
      nativeContacts: 100,
    },
  ],
  perResidueLddt: new Float32Array([0.9]),
  residues: [],
} as unknown as ComparisonMetricsResult;

const FSC_RESULT = {
  halfMap1Id: "v1",
  halfMap2Id: "v2",
  maskVolumeId: null,
  shells: [
    { shell: 1, spatialFreq: 0.01, resolutionA: 100, fscUnmasked: 0.98, fscMasked: 0.97, fscTrue: 0.96 },
    { shell: 2, spatialFreq: 0.02, resolutionA: 50, fscUnmasked: 0.6, fscMasked: 0.58, fscTrue: 0.57 },
  ],
  res05A: 3.4,
  res0143A: 2.9,
  resMasked0143A: 3.1,
  resTrue0143A: 2.8,
  phaseRandFreq: 0.5,
} as unknown as HalfMapFscResult;

const GEOMETRY_RESULT = {
  objectId: "s1",
  hydrogenMode: "explicit",
  clashscore: 4.2,
  clashCount: 3,
  worstClashes: [
    { resA: 1, resB: 2, labelA: "A:1", labelB: "B:2", overlapA: 0.4, distanceA: 2.1 },
  ],
  ramaEvaluated: 200,
  ramaFavoredPct: 96,
  ramaAllowedPct: 3.5,
  ramaOutliersPct: 0.5,
  ramaOutlierResidues: [4],
  ramaPoints: [],
  rotamerEvaluated: 100,
  rotamerOutliersPct: 1.2,
  rotamerOutlierResidues: [],
  cbetaEvaluated: 100,
  cbetaOutliers: 0,
  bondRmsz: 0.01,
  bondOutliers: 1,
  angleRmsz: 0.02,
  angleOutliers: 2,
  cisPeptides: 0,
  cisProlines: 0,
  cisNonProlines: 0,
  twistedPeptides: 1,
  chainBreaks: 0,
  molprobityScore: 1.4,
  perResidueMaxClash: [0, 0.4],
  residues: [],
} as unknown as GeometryMetricsResult;

const PREDICTION_RESULT = {
  objectId: "s1",
  format: "pdb",
  plddt: {
    scaleNormalized: 1,
    scoredCount: 100,
    mean: 88.4,
    median: 91,
    tiers: { veryHigh: 80, confident: 15, low: 4, veryLow: 1 },
    chains: [{ chainIdx: 0, chainName: "A", residueCount: 100, scoredCount: 100, mean: 88.4, median: 91, tiers: { veryHigh: 80, confident: 15, low: 4, veryLow: 1 } }],
  },
  ptm: 0.82,
  iptm: 0.7,
  rankingConfidence: 0.9,
  pdockq: 0.55,
  pdockq2: 0.61,
  ipsae: 0.72,
  interfaces: [],
  paeHeatmapDim: 0,
  paeHeatmap: null,
  perResiduePlddt: new Float32Array([90]),
  perResidueMeanPae: null,
  domains: [{ id: 1, ranges: [[1, 100]], residueCount: 100, meanIntraPae: 3.2 }],
  residues: [],
  reported: { ptm: 0.8, iptm: 0.7, rankingScore: 0.9, fractionDisordered: 0.02, hasClash: false },
} as unknown as PredictionMetricsResult;

/** 600 per-residue RMSF points, so the projection's 512-point cap is exercised. */
const TRAJECTORY_RESIDUES = Array.from({ length: 600 }, (_unused, index) => ({
  residueIndex: index,
  chainId: index < 300 ? "A" : "B",
  authSeqId: index + 1,
  compId: "ALA",
}));
const TRAJECTORY_RMSF = Float32Array.from({ length: 600 }, (_unused, index) => index / 100);
const TRAJECTORY_RESULT = {
  objectId: "s1",
  frameCount: 3,
  atomCount: 600,
  frameIndices: [0, 1, 2],
  timesPs: new Float32Array([0, 10, 20]),
  rmsd: new Float32Array([0, 1.5, 2.25]),
  rg: new Float32Array([12.1, 12.4, 12.8]),
  rmsf: TRAJECTORY_RMSF,
  residues: TRAJECTORY_RESIDUES,
  pairwiseRmsd: new Float32Array(9),
  backend: "cpu",
  adapterName: null,
  elapsedMs: 4.2,
} as unknown as TrajectoryAnalysisResult;

const INTERACTION_RESULT = {
  objectId: "s1",
  scope: "interface",
  visible: true,
  showLabels: false,
  enabledKinds: ["hbond", "salt-bridge"],
  counts: { hbond: 1, "salt-bridge": 1, "pi-stacking": 0, hydrophobic: 0, metal: 0 },
  contacts: [
    {
      id: "c1",
      kind: "hbond",
      a: {
        atomIndex: 1,
        residueIndex: 0,
        chainIndex: 0,
        chain: "A",
        residueName: "ASP",
        residueNumber: 10,
        atomName: "OD1",
        position: [0, 0, 0],
      },
      b: {
        atomIndex: 2,
        residueIndex: 1,
        chainIndex: 0,
        chain: "A",
        residueName: "LYS",
        residueNumber: 20,
        atomName: "NZ",
        position: [2.8, 0, 0],
      },
      distance: 2.8,
      angleDeg: 160,
    },
  ],
};

/** A configurable studio double that records the calls it receives. */
class FakeStudio implements CommandStudio {
  readonly objects: readonly StudioObjectSummary[];
  readonly calls: Array<{ method: string; args: unknown[] }> = [];
  private readonly fail: boolean;
  private readonly atomCounts: Readonly<Record<string, number>>;

  constructor(
    objects: readonly StudioObjectSummary[],
    options: { fail?: boolean; atomCounts?: Readonly<Record<string, number>> } = {},
  ) {
    this.objects = objects;
    this.fail = options.fail ?? false;
    this.atomCounts = options.atomCounts ?? {};
  }

  getSnapshot(): { objects: readonly StudioObjectSummary[] } {
    return { objects: this.objects };
  }

  getAtoms(objectId: string): { count: number } {
    return { count: this.atomCounts[objectId] ?? 0 };
  }

  private record(method: string, ...args: unknown[]): void {
    this.calls.push({ method, args });
    if (this.fail) throw new Error("metrics engine unavailable");
  }

  async evaluateMapModelMetrics(structureId: string, volumeId: string): Promise<MapModelMetricsResult> {
    this.record("evaluateMapModelMetrics", structureId, volumeId);
    return MAP_RESULT;
  }

  async evaluateComparisonMetrics(
    referenceId: string,
    mobileId: string,
    options?: { applyLddtColorScheme?: boolean },
  ): Promise<ComparisonMetricsResult> {
    this.record("evaluateComparisonMetrics", referenceId, mobileId, options);
    return COMPARISON_RESULT;
  }

  async evaluateHalfMapFsc(halfMap1Id: string, halfMap2Id: string): Promise<HalfMapFscResult> {
    this.record("evaluateHalfMapFsc", halfMap1Id, halfMap2Id);
    return FSC_RESULT;
  }

  async evaluateGeometryMetrics(structureId: string): Promise<GeometryMetricsResult> {
    this.record("evaluateGeometryMetrics", structureId);
    return GEOMETRY_RESULT;
  }

  async evaluatePredictionMetrics(structureId: string): Promise<PredictionMetricsResult> {
    this.record("evaluatePredictionMetrics", structureId);
    return PREDICTION_RESULT;
  }

  async analyzeTrajectory(
    objectId: string,
    options?: Record<string, unknown>,
  ): Promise<TrajectoryAnalysisResult> {
    this.record("analyzeTrajectory", objectId, options);
    return TRAJECTORY_RESULT;
  }

  async superposeStructures(
    referenceId: string,
    mobileIds: readonly string[],
    options?: { method?: "tm-align" | "sequence" | "us-align" },
  ): Promise<SuperpositionResult[]> {
    this.record("superposeStructures", referenceId, [...mobileIds], options);
    return mobileIds.map((mobileId, index) => ({
      referenceId,
      mobileId,
      method: options?.method ?? "tm-align",
      rmsd: 1.2 + index,
      alignedLength: 100 + index,
      tmScore: 0.9,
      tmScoreMobile: 0.88,
      seqIdentity: 0.6,
      matrix: [1, 0, 0, 0],
      chainMapping: [],
      flexibleDomains: [],
    }));
  }

  async measureStructureSasa(structureId: string): Promise<never> {
    this.record("measureStructureSasa", structureId);
    return {
      structureId,
      totalA2: 123.4,
      polarA2: 45.6,
      apolarA2: 77.8,
      probeRadiusA: 1.4,
      nPoints: 100,
      atomCount: 10,
      groups: [
        { groupId: 1, label: "A", kind: "polymer", totalA2: 100, polarA2: 40, apolarA2: 60, isolatedA2: 5, atomCount: 9 },
      ],
      interfaces: [
        { groupA: 1, groupB: 2, labelA: "A", labelB: "B", bsaA2: 12, deltaSasaA2: 4, buriedAA2: 5, buriedBA2: 7 },
      ],
      perResidueA2: [1, 2, 3],
    } as never;
  }

  async measureVolume(volumeId: string): Promise<never> {
    this.record("measureVolume", volumeId);
    return {
      volumeId,
      isoSigma: 3,
      isoAbsolute: 0.02,
      voxelCount: 1000,
      totalVoxels: 2000,
      voxelVolumeA3: 0.01,
      volumeA3: 10,
      surfaceAreaA2: 20,
      integratedDensity: 30,
      proteinDensityDaPerA3: 0.81,
      estimatedMwKda: 40,
    } as never;
  }

  async detectPockets(structureId: string): Promise<never> {
    this.record("detectPockets", structureId);
    return {
      structureId,
      spacingA: 1.2,
      pockets: [
        {
          rank: 1,
          volumeA3: 80,
          center: [1, 2, 3],
          radiusA: 4,
          enclosure: 0.7,
          hydrophobicFraction: 0.4,
          druggability: 0.6,
          voxelCount: 50,
          liningResidues: [
            { chain: "A", residueName: "LEU", residueNumber: 10, residueIndex: 0 },
          ],
        },
      ],
      markerObjectId: "m1",
    } as never;
  }

  async findWaters(structureId: string, volumeId: string): Promise<never> {
    this.record("findWaters", structureId, volumeId);
    return {
      structureId,
      volumeId,
      mapMean: 0.1,
      mapSigma: 0.02,
      peaks: [
        { rank: 1, position: [1, 2, 3], value: 0.2, sigma: 5, nearestDistA: 2.8, nearestAtomLabel: "A:10:O" },
      ],
      markerObjectId: "m2",
    } as never;
  }

  async checkWaters(structureId: string): Promise<never> {
    this.record("checkWaters", structureId);
    return {
      structureId,
      totalWaters: 3,
      flaggedCount: 1,
      meanBFactor: 22,
      issues: [
        {
          chain: "A",
          residueNumber: 301,
          residueName: "HOH",
          position: [1, 2, 3],
          bFactor: 70,
          nearestDistA: 2.1,
          nearestPolarDistA: 2.5,
          densitySigma: 1.0,
          flags: ["high-b", "weak-density"],
        },
      ],
    } as never;
  }

  async evaluateDaqMetrics(structureId: string, volumeId: string): Promise<never> {
    this.record("evaluateDaqMetrics", structureId, volumeId);
    return {
      structureId,
      volumeId,
      mode: "pdb",
      backend: "cpu",
      adapterName: null,
      pointCount: 100,
      halfWindow: 10,
      radius: 8,
      daqAaMean: 0.7,
      daqAaMedian: 0.72,
      daqCaMean: 0.8,
      daqCaMedian: 0.82,
      daqSsMean: 0.6,
      daqSsMedian: 0.62,
      scoredResidues: 5,
      perResidueDaqAa: new Float32Array([0.7]),
      perResidueDaqCa: new Float32Array([0.8]),
      perResidueDaqSs: new Float32Array([0.6]),
      perResidueRawAa: new Float32Array([0.7]),
      perResidueRawCa: new Float32Array([0.8]),
      perResidueRawSs: new Float32Array([0.6]),
      residues: [],
      elapsedMs: 12,
    } as never;
  }

  async detectInteractions(objectId: string, options?: unknown): Promise<never> {
    this.record("detectInteractions", objectId, options);
    return INTERACTION_RESULT as never;
  }

  async detectDockingInteractions(
    receptorId: string,
    ligandId: string,
    options?: unknown,
  ): Promise<never> {
    this.record("detectDockingInteractions", receptorId, ligandId, options);
    return INTERACTION_RESULT as never;
  }

  async fitToMap(referenceVolumeId: string, targetId: string, options?: unknown): Promise<never> {
    this.record("fitToMap", referenceVolumeId, targetId, options);
    return {
      referenceId: referenceVolumeId,
      targetId,
      targetKind: "structure",
      backend: "cpu",
      adapterName: "flashvesper-cpu",
      gridDim: 32,
      rotationCount: 100,
      elapsedMs: 50,
      poses: [
        {
          rank: 1,
          euler: [1, 2, 3],
          translation: [4, 5, 6],
          matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
          score: 0.9,
          zScore: 8,
          cc: 0.8,
          pcc: 0.7,
          overlap: 0.6,
        },
      ],
    } as never;
  }

  async morphStructures(structureIds: readonly string[], options?: unknown): Promise<never> {
    this.record("morphStructures", [...structureIds], options);
    return {
      objectId: "morph-1",
      label: "morph",
      frameCount: 30,
      matchedAtoms: 100,
      matchedResidues: 12,
      pairRmsds: [0, 0.5, 1],
      method: "corkscrew",
      backend: "wasm",
      elapsedMs: 25,
    } as never;
  }

  async loadDockingPoses(options: unknown): Promise<never> {
    this.record("loadDockingPoses", options);
    return {
      objectId: "lig-1",
      label: "Docking: ligand.pdbqt",
      format: "pdbqt",
      poses: [
        {
          index: 0,
          rank: 1,
          name: "pose-1",
          affinityKcalMol: -7.2,
          rmsdLb: 0,
          rmsdUb: 0,
          cnnScore: 0.8,
          cnnAffinity: -7.5,
          properties: {},
        },
      ],
      interactions: INTERACTION_RESULT,
    } as never;
  }

  async loadCrosslinks(structureId: string, input: string, options?: unknown): Promise<never> {
    this.record("loadCrosslinks", structureId, input, options);
    return {
      structureId,
      label: "links",
      maxDistanceA: 30,
      total: 2,
      resolved: 2,
      unresolved: 0,
      satisfied: 1,
      violated: 1,
      violationRatePct: 50,
      meanDistanceA: 20,
      maxObservedDistanceA: 35,
      links: [
        {
          index: 0,
          a: { chain: "A", residueNumber: 10, atomName: "CA" },
          b: { chain: "B", residueNumber: 20, atomName: "CA" },
          positionA: [0, 0, 0],
          positionB: [35, 0, 0],
          distanceA: 35,
          maxDistanceA: 30,
          satisfied: false,
          label: "A:10-B:20",
        },
      ],
      markerObjectId: "cm-1",
    } as never;
  }
}

describe("executeCommand: measure", () => {
  test("qscore resolves the database label aliases and returns Q-score numbers", async () => {
    const studio = new FakeStudio([object("s1", "1CBS", "structure"), object("v1", "EMD-1234", "volume")]);
    const result = await executeCommand(studio, {
      kind: "measure",
      id: "c1",
      metric: "qscore",
      labels: ["PDB 1CBS", "EMDB EMD-1234"],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.payload["objects"]).toEqual([
      { role: "structure", requested: "PDB 1CBS", label: "1CBS", kind: "structure", id: "s1" },
      { role: "volume", requested: "EMDB EMD-1234", label: "EMD-1234", kind: "volume", id: "v1" },
    ]);
    expect(result.payload["values"]).toMatchObject({ qScoreMean: 0.71, qScoreMedian: 0.74, atomInclusion: 0.93 });
    expect(studio.calls[0]).toEqual({ method: "evaluateMapModelMetrics", args: ["s1", "v1"] });
  });

  test("cc uses the same engine call but projects the correlation numbers", async () => {
    const studio = new FakeStudio([object("s1", "1CBS", "structure"), object("v1", "map.mrc", "volume")]);
    const result = await executeCommand(studio, {
      kind: "measure",
      id: "c1",
      metric: "cc",
      labels: ["1cbs", "map.mrc"],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    const values = result.payload["values"] as Record<string, unknown>;
    expect(values["ccMask"]).toBe(0.82);
    expect(values["ccMainChain"]).toBe(0.85);
    // Labels are matched case-insensitively, and the requested label is echoed.
    expect((result.payload["objects"] as Array<Record<string, unknown>>)[0]?.["requested"]).toBe("1cbs");
  });

  test("dockq evaluates the comparison and does not repaint the canvas", async () => {
    const studio = new FakeStudio([object("s1", "ref.pdb", "structure"), object("s2", "mob.pdb", "structure")]);
    const result = await executeCommand(studio, {
      kind: "measure",
      id: "c1",
      metric: "dockq",
      labels: ["ref.pdb", "mob.pdb"],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.payload["values"]).toMatchObject({ dockq: 0.63, alignedResidues: 128 });
    expect(studio.calls[0]).toEqual({
      method: "evaluateComparisonMetrics",
      args: ["s1", "s2", { applyLddtColorScheme: false }],
    });
  });

  test("fsc reports both resolution crossings and the curve", async () => {
    const studio = new FakeStudio([object("v1", "half1.mrc", "volume"), object("v2", "half2.mrc", "volume")]);
    const result = await executeCommand(studio, {
      kind: "measure",
      id: "c1",
      metric: "fsc",
      labels: ["half1.mrc", "half2.mrc"],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.payload["values"]).toMatchObject({
      res05A: 3.4,
      res0143A: 2.9,
      resMasked0143A: 3.1,
      resTrue0143A: 2.8,
    });
    expect((result.payload["values"] as { shells: unknown[] }).shells).toHaveLength(2);
    expect(studio.calls[0]).toEqual({ method: "evaluateHalfMapFsc", args: ["v1", "v2"] });
  });

  test("geometry returns the summary and omits thousands of per-residue points", async () => {
    const studio = new FakeStudio([object("s1", "1abc.pdb", "structure")]);
    const result = await executeCommand(studio, {
      kind: "measure",
      id: "c1",
      metric: "geometry",
      labels: ["1abc.pdb"],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    const values = result.payload["values"] as Record<string, unknown>;
    expect(values["clashscore"]).toBe(4.2);
    expect(values["molprobityScore"]).toBe(1.4);
    expect(values["worstClashes"]).toHaveLength(1);
    expect(values["perResidueMaxClash"]).toBeUndefined();
    // The payload must be small lossless JSON, not a typed-array dump.
    expect(() => JSON.stringify(result)).not.toThrow();
    expect(JSON.stringify(result)).not.toContain("perResidue");
  });

  test("prediction returns pLDDT, pTM and the reported confidence", async () => {
    const studio = new FakeStudio([object("s1", "model.pdb", "structure")]);
    const result = await executeCommand(studio, {
      kind: "measure",
      id: "c1",
      metric: "prediction",
      labels: ["model.pdb"],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    const values = result.payload["values"] as Record<string, unknown>;
    expect(values).toMatchObject({ format: "pdb", ptm: 0.82, iptm: 0.7 });
    expect(values["plddt"]).toMatchObject({ mean: 88.4 });
    expect(values["reported"]).toMatchObject({ ptm: 0.8 });
    expect(JSON.stringify(result)).not.toContain("perResidue");
  });

  test("trajectory caps frames, samples the RMSF profile and keeps plain JSON arrays", async () => {
    const studio = new FakeStudio([object("s1", "run.xtc", "structure")]);
    const result = await executeCommand(studio, {
      kind: "measure",
      id: "c1",
      metric: "trajectory",
      labels: ["run.xtc"],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(studio.calls[0]).toEqual({
      method: "analyzeTrajectory",
      args: ["s1", { refFrame: 0, maxFrames: 200, pairwise: false }],
    });
    const values = result.payload["values"] as Record<string, unknown>;
    expect(values["framesAnalyzed"]).toBe(3);
    expect(values["traceAtomCount"]).toBe(600);
    expect(values["timesPs"]).toEqual([0, 10, 20]);
    expect(values["rmsd"]).toEqual([0, 1.5, 2.25]);
    expect(Array.isArray(values["rg"])).toBe(true);
    expect(values["pairwiseRmsd"]).not.toBeInstanceOf(Float32Array);
    expect(values["pairwiseRmsd"]).toContain("omitted");
    const rmsf = values["rmsf"] as {
      count: number;
      mean: number;
      max: number;
      stride: number;
      sampled: boolean;
      points: Array<Record<string, unknown>>;
    };
    expect(rmsf.count).toBe(600);
    expect(rmsf.stride).toBe(2);
    expect(rmsf.sampled).toBe(true);
    expect(rmsf.points).toHaveLength(300);
    expect(rmsf.points[0]).toEqual({
      residueIndex: 0,
      chainId: "A",
      authSeqId: 1,
      compId: "ALA",
      rmsf: 0,
    });
    expect(rmsf.points[1]).toMatchObject({ residueIndex: 2, chainId: "A", authSeqId: 3 });
    expect(Number(rmsf.points[1]?.["rmsf"])).toBeCloseTo(0.02, 5);
    expect(rmsf.max).toBeCloseTo(5.99, 5);
    expect(rmsf.mean).toBeCloseTo(2.995, 5);
    expect(JSON.stringify(result)).not.toContain('"0":');
  });

  test("X-ray density titles resolve to the model and generated map labels", async () => {
    const studio = new FakeStudio([
      object("s1", "1CBS", "structure"),
      object("v1", "1CBS 2Fo-Fc", "volume"),
      object("v2", "1CBS Fo-Fc", "volume"),
    ]);
    const result = await executeCommand(studio, {
      kind: "measure",
      id: "c1",
      metric: "qscore",
      labels: ["X-ray Density 1CBS", "1CBS 2Fo-Fc"],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    const objects = result.payload["objects"] as Array<Record<string, unknown>>;
    expect(objects[0]).toMatchObject({ role: "structure", label: "1CBS", id: "s1" });
    expect(objects[1]).toMatchObject({ role: "volume", label: "1CBS 2Fo-Fc", id: "v1" });
    expect(studio.calls[0]).toEqual({ method: "evaluateMapModelMetrics", args: ["s1", "v1"] });
  });
});

describe("executeCommand: label failures", () => {
  test("no studio is no-client", async () => {
    const result = await executeCommand(undefined, {
      kind: "measure",
      id: "c1",
      metric: "geometry",
      labels: ["1abc.pdb"],
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error.code).toBe("no-client");
    expect(result.error.message).toContain("No BioViewer is open");
  });

  test("an unknown label lists what is loaded", async () => {
    const studio = new FakeStudio([object("s1", "1abc.pdb", "structure")]);
    const result = await executeCommand(studio, {
      kind: "measure",
      id: "c1",
      metric: "geometry",
      labels: ["nope.pdb"],
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error.code).toBe("unknown-label");
    expect(result.error.message).toContain('"nope.pdb"');
    expect(result.error.message).toContain("1abc.pdb");
  });

  test("a volume where a structure is required is wrong-kind", async () => {
    const studio = new FakeStudio([object("v1", "map.mrc", "volume")]);
    const result = await executeCommand(studio, {
      kind: "measure",
      id: "c1",
      metric: "geometry",
      labels: ["map.mrc"],
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error.code).toBe("wrong-kind");
    expect(result.error.message).toContain("volume");
    expect(result.error.message).toContain("structure");
    expect(studio.calls).toHaveLength(0);
  });

  test("two structures under one label are ambiguous, not picked silently", async () => {
    const studio = new FakeStudio([
      object("s1", "1abc.pdb", "structure"),
      object("s2", "1abc.pdb", "structure"),
    ]);
    const result = await executeCommand(studio, {
      kind: "measure",
      id: "c1",
      metric: "geometry",
      labels: ["1abc.pdb"],
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error.code).toBe("ambiguous-label");
    expect(result.error.message).toContain("2 structure objects");
    expect(studio.calls).toHaveLength(0);
  });

  test("a studio without the engine method is unsupported, not a crash", async () => {
    const studio = { getSnapshot: () => ({ objects: [object("s1", "1abc.pdb", "structure")] }) };
    const result = await executeCommand(studio, {
      kind: "measure",
      id: "c1",
      metric: "geometry",
      labels: ["1abc.pdb"],
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error.code).toBe("unsupported");
    expect(result.error.message).toContain("evaluateGeometryMetrics");
  });

  test("an engine rejection becomes one engine-error message", async () => {
    const studio = new FakeStudio([object("s1", "1abc.pdb", "structure")], { fail: true });
    const result = await executeCommand(studio, {
      kind: "measure",
      id: "c1",
      metric: "geometry",
      labels: ["1abc.pdb"],
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error.code).toBe("engine-error");
    expect(result.error.message).toContain("MolStudio rejected the measure request");
    expect(result.error.message).toContain("metrics engine unavailable");
  });
});

describe("executeCommand: align", () => {
  test("superposes each mobile and maps engine ids back to caller labels", async () => {
    const studio = new FakeStudio(
      [
        object("s1", "ref.pdb", "structure"),
        object("s2", "mob1.pdb", "structure"),
        object("s3", "mob2.pdb", "structure"),
      ],
      { atomCounts: { s1: 100, s2: 42, s3: 58 } },
    );
    const result = await executeCommand(studio, {
      kind: "align",
      id: "c1",
      reference: "ref.pdb",
      mobiles: ["mob1.pdb", "mob2.pdb"],
      method: "us-align",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.payload["method"]).toBe("us-align");
    expect(result.payload["reference"]).toMatchObject({ label: "ref.pdb", atomCount: 100 });
    const results = result.payload["results"] as Array<Record<string, unknown>>;
    expect(results.map((entry) => entry["mobile"])).toEqual(["mob1.pdb", "mob2.pdb"]);
    expect(results[0]).toMatchObject({ label: "mob1.pdb", rmsd: 1.2, alignedResidues: 100, atomCount: 42 });
    expect(results[1]).toMatchObject({ label: "mob2.pdb", rmsd: 2.2, alignedResidues: 101, atomCount: 58 });
    expect(studio.calls[0]).toEqual({
      method: "superposeStructures",
      args: ["s1", ["s2", "s3"], { method: "us-align" }],
    });
    expect(() => JSON.stringify(result)).not.toThrow();
  });

  test("defaults to us-align and keeps a non-default method", async () => {
    const studio = new FakeStudio([object("s1", "ref.pdb", "structure"), object("s2", "mob.pdb", "structure")]);
    const defaulted = await executeCommand(studio, {
      kind: "align",
      id: "c1",
      reference: "ref.pdb",
      mobiles: ["mob.pdb"],
    });
    expect(defaulted.ok).toBe(true);
    if (!defaulted.ok) throw new Error("expected success");
    expect(defaulted.payload["method"]).toBe("us-align");

    await executeCommand(studio, {
      kind: "align",
      id: "c2",
      reference: "ref.pdb",
      mobiles: ["mob.pdb"],
      method: "sequence",
    });
    expect(studio.calls[1]?.args[2]).toEqual({ method: "sequence" });
  });

  test("a mobile of the wrong kind fails before the engine runs", async () => {
    const studio = new FakeStudio([object("s1", "ref.pdb", "structure"), object("v1", "map.mrc", "volume")]);
    const result = await executeCommand(studio, {
      kind: "align",
      id: "c1",
      reference: "ref.pdb",
      mobiles: ["map.mrc"],
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error.code).toBe("wrong-kind");
    expect(studio.calls).toHaveLength(0);
  });
});

// ── client poll loop ───────────────────────────────────────────────────────

const routeUrl = (route: string): string => `https://host/prefix/${route}`;

const json = (body: unknown, status = 200): Promise<Response> =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

const parked = (init?: RequestInit): Promise<Response> =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
  });

async function until(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition was never met");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

interface FetchCall {
  readonly url: string;
  readonly method: string | undefined;
  readonly body: string | undefined;
  readonly signal: AbortSignal | undefined;
}

/** A fetch double that records its calls and forwards `init` to the answer. */
function fetchScript(
  answer: (call: FetchCall) => Promise<Response>,
): { impl: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: FetchCall = {
      url: String(input),
      method: init?.method,
      body: typeof init?.body === "string" ? init.body : undefined,
      signal: init?.signal ?? undefined,
    };
    calls.push(call);
    // Forwarding `init` is load-bearing: a parked answer only settles through
    // the abort signal it is handed, so dropping it would hang the loop.
    return answer(call);
  }) as unknown as typeof fetch;
  return { impl, calls };
}

/** Register a fake command studio as `StudioLike` (the loader members unused). */
function registerFakeStudio(sessionId: string, studio: FakeStudio): void {
  registerStudio(sessionId, studio as unknown as StudioLike, () => {});
}

afterEach(() => {
  resetStudios();
});

describe("executeCommand: extended analyses and loaders", () => {
  test("parseCommand accepts and validates the new command kinds", () => {
    const commands: StudioCommand[] = [
      { kind: "analyze", id: "a1", metric: "waters", labels: ["prot", "map"] },
      { kind: "interactions", id: "i1", target: "prot", ligand: "lig", scope: "interface", kinds: ["hbond"] },
      { kind: "fit", id: "f1", volume: "map", target: "prot", applyBest: false },
      { kind: "morph", id: "m1", from: "open", to: "closed", frames: 20, method: "corkscrew" },
      { kind: "docking", id: "d1", receptor: "prot", ligand: "/data/poses.pdbqt", format: "pdbqt" },
      { kind: "crosslinks", id: "x1", structure: "prot", path: "/data/links.csv", maxDistanceA: 30 },
    ];
    for (const command of commands) expect(parseCommand(command)).toEqual(command);
    expect(parseCommand({ ...commands[0]!, labels: ["prot"] })).toBeUndefined();
    expect(parseCommand({ ...commands[1]!, target: "a", ligand: "A" })).toBeUndefined();
    expect(parseCommand({ ...commands[2]!, applyBest: "yes" })).toBeUndefined();
    expect(parseCommand({ ...commands[3]!, from: "same", to: "same" })).toBeUndefined();
    expect(parseCommand({ ...commands[3]!, frames: 1 })).toBeUndefined();
    expect(parseCommand({ ...commands[4]!, format: "mol2" })).toBeUndefined();
    expect(parseCommand({ ...commands[5]!, maxDistanceA: 0 })).toBeUndefined();
  });

  test("every bio_analyze metric dispatches to its MolStudio method", async () => {
    const cases = [
      ["sasa", ["prot"], "measureStructureSasa"],
      ["volume", ["map"], "measureVolume"],
      ["pockets", ["prot"], "detectPockets"],
      ["waters", ["prot", "map"], "findWaters"],
      ["water-check", ["prot"], "checkWaters"],
      ["daq", ["prot", "map"], "evaluateDaqMetrics"],
    ] as const;
    for (const [metric, labels, method] of cases) {
      const studio = new FakeStudio([object("s1", "prot", "structure"), object("v1", "map", "volume")]);
      const result = await executeCommand(studio, { kind: "analyze", id: `a-${metric}`, metric, labels });
      expect(result.ok).toBe(true);
      expect(studio.calls[0]?.method).toBe(method);
      if (!result.ok) continue;
      const values = result.payload["values"] as Record<string, unknown>;
      expect(JSON.stringify(values)).not.toContain("Float32Array");
      if (metric === "sasa") expect(values["totalA2"]).toBe(123.4);
      if (metric === "volume") expect(values["estimatedMwKda"]).toBe(40);
      if (metric === "daq") expect(values["daqAaMean"]).toBe(0.7);
    }
  });

  test("interactions resolves receptor/ligand labels and strips coordinates from contacts", async () => {
    const studio = new FakeStudio([object("s1", "prot", "structure"), object("s2", "lig", "structure")]);
    const result = await executeCommand(studio, {
      kind: "interactions",
      id: "i1",
      target: "prot",
      ligand: "lig",
      scope: "interface",
      kinds: ["hbond"],
      maxInteractions: 5,
    });
    expect(result.ok).toBe(true);
    expect(studio.calls[0]).toEqual({
      method: "detectDockingInteractions",
      args: ["s1", "s2", { scope: "interface", kinds: ["hbond"], maxInteractions: 5 }],
    });
    if (!result.ok) return;
    const interactions = result.payload["interactions"] as Record<string, unknown>;
    expect(interactions["counts"]).toMatchObject({ hbond: 1 });
    expect(interactions["contacts"]).toEqual([
      expect.objectContaining({ kind: "hbond", distanceA: 2.8, angleDeg: 160 }),
    ]);
    expect(JSON.stringify(interactions)).not.toContain("position");
  });

  test("fit and morph return bounded object metadata", async () => {
    const studio = new FakeStudio([
      object("s1", "open", "structure"),
      object("s2", "closed", "structure"),
      object("v1", "map", "volume"),
    ]);
    const fit = await executeCommand(studio, {
      kind: "fit",
      id: "f1",
      volume: "map",
      target: "open",
      applyBest: false,
    });
    expect(fit.ok).toBe(true);
    expect(studio.calls[0]).toEqual({ method: "fitToMap", args: ["v1", "s1", { applyBest: false }] });
    const morph = await executeCommand(studio, {
      kind: "morph",
      id: "m1",
      from: "open",
      to: "closed",
      frames: 20,
      method: "linear",
      easing: "sine",
      label: "m",
    });
    expect(morph.ok).toBe(true);
    expect(studio.calls[1]).toEqual({
      method: "morphStructures",
      args: [["s1", "s2"], { frames: 20, method: "linear", easing: "sine", label: "m" }],
    });
    if (morph.ok) {
      const values = morph.payload["result"] as Record<string, unknown>;
      expect(values["objectId"]).toBe("morph-1");
      expect(values["frameCount"]).toBe(30);
    }
  });

  test("docking and crosslinks read their files and call the MolStudio loaders", async () => {
    const studio = new FakeStudio([object("s1", "prot", "structure")]);
    const reads: string[] = [];
    const readFile = async (path: string) => {
      reads.push(path);
      return { bytes: new TextEncoder().encode(path.endsWith(".pdbqt") ? "MODEL" : "1,2"), gzip: false };
    };
    const docking = await executeCommand(
      studio,
      {
        kind: "docking",
        id: "d1",
        receptor: "prot",
        ligand: "/data/ligand.pdbqt",
        showInteractions: true,
      },
      readFile,
    );
    expect(docking.ok).toBe(true);
    expect(studio.calls[0]).toEqual({
      method: "loadDockingPoses",
      args: [{
        data: "MODEL",
        label: "Docking: ligand.pdbqt",
        format: "pdbqt",
        receptorId: "s1",
        showInteractions: true,
      }],
    });
    const crosslinks = await executeCommand(
      studio,
      {
        kind: "crosslinks",
        id: "x1",
        structure: "prot",
        path: "/data/links.csv",
        maxDistanceA: 30,
        showMarkers: true,
      },
      readFile,
    );
    expect(crosslinks.ok).toBe(true);
    expect(reads).toEqual(["/data/ligand.pdbqt", "/data/links.csv"]);
    expect(studio.calls[1]).toMatchObject({
      method: "loadCrosslinks",
      args: ["s1", "1,2", { maxDistanceA: 30, showMarkers: true }],
    });
    if (crosslinks.ok) {
      expect((crosslinks.payload["result"] as Record<string, unknown>)["violated"]).toBe(1);
    }
  });
});

describe("pollCommand / submitCommandResult", () => {
  test("asks our route for the active session and validates the command", async () => {
    const command: StudioCommand = { kind: "measure", id: "command-9", metric: "geometry", labels: ["1abc.pdb"] };
    const { impl, calls } = fetchScript(() => json({ ok: true, value: { command } }));
    expect(await pollCommand({ sessionId: "s1", fetchImpl: impl, routeUrl })).toEqual(command);
    expect(calls[0]?.url).toBe("https://host/prefix/bioviewer/command?sessionId=s1");
  });

  test("returns null when the hold expires, and drops an unrecognised command", async () => {
    const { impl } = fetchScript(() => json({ ok: true, value: { command: null } }));
    expect(await pollCommand({ sessionId: "s1", fetchImpl: impl, routeUrl })).toBeNull();

    const skewed = fetchScript(() => json({ ok: true, value: { command: { kind: "export" } } }));
    expect(await pollCommand({ sessionId: "s1", fetchImpl: skewed.impl, routeUrl })).toBeNull();
  });

  test("throws on an HTTP or envelope failure so the loop can back off", async () => {
    const http = fetchScript(() => json({ ok: false, error: "nope" }, 500));
    await expect(pollCommand({ sessionId: "s1", fetchImpl: http.impl, routeUrl })).rejects.toThrow("HTTP 500");

    const envelope = fetchScript(() => json({ ok: false, error: { code: "forbidden", message: "x" } }));
    await expect(pollCommand({ sessionId: "s1", fetchImpl: envelope.impl, routeUrl })).rejects.toThrow(
      "error envelope",
    );
  });

  test("posts the session and the result envelope", async () => {
    const result = commandSuccess("command-1", { values: { qScoreMean: 0.7 } });
    const { impl, calls } = fetchScript(() => json({ ok: true, value: { accepted: true } }));
    expect(await submitCommandResult({ sessionId: "s1", result, fetchImpl: impl, routeUrl })).toBe(true);
    expect(calls[0]?.url).toBe("https://host/prefix/bioviewer/result");
    expect(calls[0]?.method).toBe("POST");
    expect(JSON.parse(calls[0]?.body ?? "")).toEqual({ sessionId: "s1", result });
  });

  test("reports accepted:false for a result that arrived too late", async () => {
    const { impl } = fetchScript(() => json({ ok: true, value: { accepted: false } }));
    expect(
      await submitCommandResult({
        sessionId: "s1",
        result: commandSuccess("command-1", {}),
        fetchImpl: impl,
        routeUrl,
      }),
    ).toBe(false);
  });
});

describe("startAgentCommands", () => {
  test("receives a command, executes it against the live studio and posts the result", async () => {
    registerFakeStudio("s1", new FakeStudio([object("s1", "1abc.pdb", "structure")]));
    let polls = 0;
    const { impl, calls } = fetchScript((call) => {
      if (call.method === "POST") return json({ ok: true, value: { accepted: true } });
      polls += 1;
      if (polls === 1) {
        return json({
          ok: true,
          value: {
            command: { kind: "measure", id: "command-1", metric: "geometry", labels: ["1abc.pdb"] },
          },
        });
      }
      return parked(call.signal === undefined ? undefined : { signal: call.signal });
    });

    const stop = startAgentCommands({
      getSessionId: () => "s1",
      subscribeSession: () => () => {},
      getStudio: (sessionId) => {
        const studio = new FakeStudio([object("s1", "1abc.pdb", "structure")]);
        return sessionId === "s1" ? (studio as unknown as StudioLike) : undefined;
      },
      fetchImpl: impl,
      routeUrl,
      retryDelayMs: 5,
      minPollIntervalMs: 10,
    });

    await until(() => calls.some((call) => call.method === "POST"));
    const post = calls.find((call) => call.method === "POST")!;
    const body = JSON.parse(post.body ?? "") as {
      sessionId: string;
      result: { ok: boolean; payload?: Record<string, unknown>; error?: { code: string } };
    };
    expect(body.sessionId).toBe("s1");
    expect(body.result.ok).toBe(true);
    expect(body.result.payload?.["values"]).toMatchObject({ molprobityScore: 1.4 });
    stop();
  });

  test("answers no-client when the session has no BioViewer tab", async () => {
    let polls = 0;
    const { impl, calls } = fetchScript((call) => {
      if (call.method === "POST") return json({ ok: true, value: { accepted: true } });
      polls += 1;
      if (polls === 1) {
        return json({
          ok: true,
          value: {
            command: { kind: "measure", id: "command-2", metric: "geometry", labels: ["1abc.pdb"] },
          },
        });
      }
      return parked(call.signal === undefined ? undefined : { signal: call.signal });
    });

    const stop = startAgentCommands({
      getSessionId: () => "s1",
      subscribeSession: () => () => {},
      // No studio registered for this session.
      fetchImpl: impl,
      routeUrl,
      retryDelayMs: 5,
      minPollIntervalMs: 10,
    });

    await until(() => calls.some((call) => call.method === "POST"));
    const post = calls.find((call) => call.method === "POST")!;
    const body = JSON.parse(post.body ?? "") as { result: { ok: boolean; error?: { code: string } } };
    expect(body.result.ok).toBe(false);
    expect(body.result.error?.code).toBe("no-client");
    stop();
  });

  test("a no-client failure names the sessions that did poll", async () => {
    // The failure this exists for: the sidebar polls a different session id than
    // the tool call carries. Nothing throws, both sides look healthy, and every
    // request is parked forever. Naming the polled ids turns that into one line.
    const registry = new CommandRegistry();
    await registry.wait("session-other", { signal: new AbortController().signal, timeoutMs: 5 });
    const failure = await registry.request(
      "session-mine",
      { kind: "measure", metric: "geometry", labels: ["1abc.pdb"] },
      { timeoutMs: 8, signal: new AbortController().signal },
    );
    expect(failure.ok).toBe(false);
    if (failure.ok) return;
    expect(failure.error.code).toBe("no-client");
    expect(failure.error.message).toContain("session-other");
    expect(failure.error.message).not.toContain("session-mine");
    registry.dispose();
  });

  test("the no-client message is honest when nothing ever polled", async () => {
    const registry = new CommandRegistry();
    const failure = await registry.request(
      "session-mine",
      { kind: "measure", metric: "geometry", labels: ["1abc.pdb"] },
      { timeoutMs: 8, signal: new AbortController().signal },
    );
    expect(failure.ok).toBe(false);
    if (failure.ok) return;
    expect(failure.error.message).toContain("has polled this host yet");
    registry.dispose();
  });

  test("dispose stops the loop and releases the parked poll", async () => {
    let settled = false;
    const impl = (async (_input: string | URL | Request, init?: RequestInit) => {
      try {
        return await parked(init);
      } finally {
        settled = true;
      }
    }) as unknown as typeof fetch;
    const stop = startAgentCommands({
      getSessionId: () => "s1",
      subscribeSession: () => () => {},
      fetchImpl: impl,
      routeUrl,
      retryDelayMs: 5,
      minPollIntervalMs: 10,
    });
    await until(() => !settled);
    stop();
    await until(() => settled);
    expect(settled).toBe(true);
  });

  test("picks up a session id that changed without a subscribe callback", async () => {
    // The subscription is the fast path, not the only one: a page that restores
    // a session before the loop starts never fires it, and a loop that trusted
    // its cached id would poll the previous conversation forever while the host
    // parked every request. Re-reading per iteration makes it self-heal.
    const seen: string[] = [];
    const { impl } = fetchScript((call) => {
      seen.push(new URL(call.url).searchParams.get("sessionId") ?? "");
      return Promise.resolve(json({ ok: true, value: { command: null } }));
    });
    let session = "s1";
    const stop = startAgentCommands({
      getSessionId: () => session,
      subscribeSession: () => () => {},
      fetchImpl: impl,
      routeUrl,
      retryDelayMs: 5,
      minPollIntervalMs: 10,
    });
    await until(() => seen.length >= 2);
    session = "s2";
    await until(() => seen.includes("s2"));
    stop();
    expect(seen[0]).toBe("s1");
  });

  test("waits while no session is mounted", async () => {
    let polls = 0;
    const { impl, calls } = fetchScript(() => {
      polls += 1;
      return json({ ok: true, value: { command: null } });
    });
    const stop = startAgentCommands({
      getSessionId: () => undefined,
      subscribeSession: () => () => {},
      fetchImpl: impl,
      routeUrl,
      retryDelayMs: 5,
      minPollIntervalMs: 10,
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    stop();
    expect(calls.filter((call) => call.method === "GET").length).toBeLessThanOrEqual(polls);
    expect(polls).toBe(0);
  });
});
