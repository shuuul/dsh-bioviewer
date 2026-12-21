/**
 * Client half of agent analysis: the loop that receives a command from the
 * host, runs it against the live MolStudio, and posts the numbers back.
 *
 * The transport is the same long poll the open loop uses, extended with a
 * return path:
 *
 * - `GET bioviewer/command?sessionId=…` is held open by the host until it has a
 *   command (or its ~25 s hold expires), so an idle sidebar parks one request
 *   instead of reconnecting on a timer;
 * - the command is executed against the most recently registered studio for
 *   that session, with labels resolved to Mol* objects (ids never cross the
 *   wire);
 * - `POST bioviewer/result` carries one serialisable envelope back.
 *
 * The loop is scoped to the **active session** exactly like the open loop: a
 * command queued for a sidebar the reader has navigated away from is dropped
 * rather than answered with another conversation's objects. A command that is
 * already executing is answered anyway — abandoning it would only make the
 * waiting tool time out.
 *
 * @module dsh-bioviewer/client/agent-commands
 */
import type {
  ComparisonMetricsResult,
  GeometryMetricsResult,
  HalfMapFscResult,
  MapModelMetricsResult,
  PredictionMetricsResult,
  SuperpositionResult,
  TrajectoryAnalysisOptions,
  TrajectoryAnalysisResult,
} from "@molstudio/core";
import {
  commandFailure,
  commandSuccess,
  MEASURE_REQUIREMENTS,
  parseCommand,
  TRAJECTORY_ANALYSIS_MAX_FRAMES,
  TRAJECTORY_ANALYSIS_MAX_PROFILE_POINTS,
  type AlignCommand,
  type CommandJson,
  type CommandPayload,
  type CommandResult,
  type MeasureCommand,
  type StudioCommand,
} from "../shared/commands";
import {
  resolveStudioObject,
  type StudioLike,
  type StudioObjectMatch,
  type StudioObjectSummary,
} from "./load";
import { latestStudio } from "./studios";
import { pluginRouteUrl } from "./transport";

/** Our host routes, written without a leading slash (see `./transport.ts`). */
export const COMMAND_ROUTE = "bioviewer/command";
export const RESULT_ROUTE = "bioviewer/result";

/**
 * The slice of `MolStudio` 0.4 the executor drives.
 *
 * Every method is optional so the executor can report a studio that is too old
 * (or a test double without one method) instead of calling `undefined`. A real
 * `MolStudio` satisfies this structurally.
 */
export interface CommandStudio {
  getSnapshot(): { readonly objects: readonly StudioObjectSummary[] };
  evaluateMapModelMetrics?(
    structureId: string,
    volumeId: string,
  ): Promise<MapModelMetricsResult>;
  evaluateComparisonMetrics?(
    referenceId: string,
    mobileId: string,
    options?: { applyLddtColorScheme?: boolean },
  ): Promise<ComparisonMetricsResult>;
  evaluateHalfMapFsc?(halfMap1Id: string, halfMap2Id: string): Promise<HalfMapFscResult>;
  evaluateGeometryMetrics?(structureId: string): Promise<GeometryMetricsResult>;
  evaluatePredictionMetrics?(structureId: string): Promise<PredictionMetricsResult>;
  superposeStructures?(
    referenceId: string,
    mobileIds: readonly string[],
    options?: { method?: "tm-align" | "sequence" | "us-align" },
  ): Promise<SuperpositionResult[]>;
  /** `MolStudio.analyzeTrajectory`: RMSD / Rg / RMSF for one loaded trajectory. */
  analyzeTrajectory?(
    objectId: string,
    options?: TrajectoryAnalysisOptions,
  ): Promise<TrajectoryAnalysisResult>;
  /** Present on a real `MolStudio`; used only for the atom counts in `bio_align`. */
  getAtoms?(objectId: string): { readonly count: number };
}

/**
 * View a registered studio as the command surface.
 *
 * `registerStudio` stores the instance as `StudioLike` — the loader slice — but
 * the value is the real `MolStudio`. The executor checks each method before
 * calling it, so the cast can never turn a missing method into a crash.
 */
export function commandStudioOf(studio: StudioLike): CommandStudio {
  return studio as unknown as CommandStudio;
}

/** Message for a session whose sidebar is connected but has no BioViewer tab. */
const NO_STUDIO_MESSAGE =
  "No BioViewer is open in this session, so there is no studio to measure. "
  + "Open a structure with bio_open (or the BioViewer tab) and call again.";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** One label that resolved to a live object, with the role it plays. */
interface ResolvedObject {
  readonly role: string;
  readonly requested: string;
  readonly object: StudioObjectSummary;
}

/** The failure for a label the studio could not resolve to exactly one object. */
function lookupFailure(
  studio: CommandStudio,
  command: StudioCommand,
  requested: string,
  expectedKind: string,
  match: Extract<StudioObjectMatch, { ok: false }>,
): CommandResult {
  switch (match.reason) {
    case "unavailable":
      return commandFailure(
        command.id,
        "no-client",
        `This MolStudio cannot report its objects, so "${requested}" cannot be resolved.`,
      );
    case "wrong-kind": {
      const kinds = [...new Set(match.candidates.map((object) => object.kind ?? "object"))];
      return commandFailure(
        command.id,
        "wrong-kind",
        `"${requested}" is ${kinds.length === 1 ? `a ${kinds[0]}` : `one of ${kinds.join(", ")}`}, `
          + `but this measurement needs a ${expectedKind}.`,
      );
    }
    case "ambiguous":
      return commandFailure(
        command.id,
        "ambiguous-label",
        `"${requested}" matches ${match.candidates.length} ${expectedKind} objects `
          + `(${match.candidates.map((object) => `${object.label} [${object.id}]`).join(", ")}). `
          + "Remove or rename one, then try again.",
      );
    case "missing":
    default: {
      const labels = studio.getSnapshot().objects.map((object) => object.label);
      const loaded = labels.length === 0 ? "the viewer is empty" : `loaded: ${labels.slice(0, 12).join(", ")}`;
      return commandFailure(
        command.id,
        "unknown-label",
        `No loaded object is labelled "${requested}" (${loaded}). `
          + "Use the title bio_open / bio_add reported, or the label shown on the canvas.",
      );
    }
  }
}

/** The failure for a `MolStudio` that predates the method a metric needs. */
function missingMethod(command: StudioCommand, method: string): CommandResult {
  return commandFailure(
    command.id,
    "unsupported",
    `This MolStudio has no ${method}(); dsh-bioviewer needs @molstudio/core >= 0.4.0 for analysis.`,
  );
}

/** The object identities a payload reports, in role order. */
function objectsPayload(resolved: readonly ResolvedObject[]): CommandJson {
  return resolved.map(({ role, requested, object }) => ({
    role,
    requested,
    label: object.label,
    kind: object.kind ?? null,
    id: object.id,
  }));
}

/**
 * Run one command against one live studio.
 *
 * Never throws: every outcome — a missing studio, an unknown label, a missing
 * engine method, an engine rejection — is a {@link CommandResult} failure with
 * a code the host can report verbatim. `bio_measure` and `bio_align` turn that
 * into one readable tool error.
 */
export async function executeCommand(
  studio: CommandStudio | undefined,
  command: StudioCommand,
): Promise<CommandResult> {
  try {
    if (studio === undefined) return commandFailure(command.id, "no-client", NO_STUDIO_MESSAGE);
    return command.kind === "measure"
      ? await executeMeasure(studio, command)
      : await executeAlign(studio, command);
  } catch (error) {
    return commandFailure(
      command.id,
      "engine-error",
      `MolStudio rejected the ${command.kind} request: ${messageOf(error)}`,
    );
  }
}

async function executeMeasure(studio: CommandStudio, command: MeasureCommand): Promise<CommandResult> {
  const requirement = MEASURE_REQUIREMENTS[command.metric];
  if (command.labels.length !== requirement.kinds.length) {
    return commandFailure(
      command.id,
      "bad-request",
      `${command.metric} needs exactly ${requirement.kinds.length} label(s); got ${command.labels.length}.`,
    );
  }

  const resolved: ResolvedObject[] = [];
  for (let index = 0; index < command.labels.length; index += 1) {
    const requested = command.labels[index]!;
    const expectedKind = requirement.kinds[index]!;
    const match = resolveStudioObject(studio, requested, expectedKind);
    if (!match.ok) return lookupFailure(studio, command, requested, expectedKind, match);
    resolved.push({ role: requirement.roles[index]!, requested, object: match.object });
  }

  let values: CommandPayload;
  switch (command.metric) {
    case "qscore":
    case "cc": {
      const evaluate = studio.evaluateMapModelMetrics;
      if (evaluate === undefined) return missingMethod(command, "evaluateMapModelMetrics");
      const structure = resolved[0]!.object;
      const volume = resolved[1]!.object;
      // No color-scheme option: an agent measurement must not repaint the
      // user's canvas behind their back.
      const result = await evaluate.call(studio, structure.id, volume.id);
      values = command.metric === "qscore" ? qScoreValues(result) : ccValues(result);
      break;
    }
    case "dockq": {
      const evaluate = studio.evaluateComparisonMetrics;
      if (evaluate === undefined) return missingMethod(command, "evaluateComparisonMetrics");
      const reference = resolved[0]!.object;
      const mobile = resolved[1]!.object;
      // Same reason as above: measurement is read-only for the view. The lddt
      // coloring is a UI affordance of the Metrics panel, not a side effect a
      // tool call should have.
      const result = await evaluate.call(studio, reference.id, mobile.id, { applyLddtColorScheme: false });
      values = comparisonValues(result);
      break;
    }
    case "fsc": {
      const evaluate = studio.evaluateHalfMapFsc;
      if (evaluate === undefined) return missingMethod(command, "evaluateHalfMapFsc");
      const result = await evaluate.call(studio, resolved[0]!.object.id, resolved[1]!.object.id);
      values = fscValues(result);
      break;
    }
    case "geometry": {
      const evaluate = studio.evaluateGeometryMetrics;
      if (evaluate === undefined) return missingMethod(command, "evaluateGeometryMetrics");
      const result = await evaluate.call(studio, resolved[0]!.object.id);
      values = geometryValues(result);
      break;
    }
    case "prediction": {
      const evaluate = studio.evaluatePredictionMetrics;
      if (evaluate === undefined) return missingMethod(command, "evaluatePredictionMetrics");
      const result = await evaluate.call(studio, resolved[0]!.object.id);
      values = predictionValues(result);
      break;
    }
    case "trajectory": {
      const analyze = studio.analyzeTrajectory;
      if (analyze === undefined) return missingMethod(command, "analyzeTrajectory");
      const result = await analyze.call(studio, resolved[0]!.object.id, {
        refFrame: 0,
        maxFrames: TRAJECTORY_ANALYSIS_MAX_FRAMES,
        pairwise: false,
      });
      values = trajectoryValues(result);
      break;
    }
    default:
      return commandFailure(
        command.id,
        "bad-request",
        `Unknown measure metric "${String((command as { metric?: unknown }).metric)}".`,
      );
  }

  return commandSuccess(command.id, {
    metric: command.metric,
    objects: objectsPayload(resolved),
    values,
  });
}

async function executeAlign(studio: CommandStudio, command: AlignCommand): Promise<CommandResult> {
  const reference = resolveStudioObject(studio, command.reference, "structure");
  if (!reference.ok) {
    return lookupFailure(studio, command, command.reference, "structure", reference);
  }

  const mobiles: ResolvedObject[] = [];
  for (const requested of command.mobiles) {
    const match = resolveStudioObject(studio, requested, "structure");
    if (!match.ok) return lookupFailure(studio, command, requested, "structure", match);
    mobiles.push({ role: "mobile", requested, object: match.object });
  }

  const superpose = studio.superposeStructures;
  if (superpose === undefined) return missingMethod(command, "superposeStructures");
  const method = command.method ?? "us-align";
  const results = await superpose.call(
    studio,
    reference.object.id,
    mobiles.map((mobile) => mobile.object.id),
    { method },
  );

  // Match results back to the CALLER's labels: the engine reports Mol* ids,
  // which are per-client and meaningless to the model.
  const byId = new Map(mobiles.map((mobile) => [mobile.object.id, mobile]));
  const mapped: CommandJson = results.map((result) => {
    const match = byId.get(result.mobileId);
    return {
      mobile: match?.requested ?? result.mobileId,
      label: match?.object.label ?? result.mobileId,
      id: result.mobileId,
      rmsd: result.rmsd,
      alignedResidues: result.alignedLength,
      tmScore: result.tmScore,
      tmScoreMobile: result.tmScoreMobile,
      seqIdentity: result.seqIdentity,
      method: result.method,
      modeUsed: result.modeUsed ?? null,
      mirrored: result.mirrored ?? null,
      atomCount: atomCountOf(studio, result.mobileId),
    };
  });

  return commandSuccess(command.id, {
    reference: {
      requested: command.reference,
      label: reference.object.label,
      id: reference.object.id,
      atomCount: atomCountOf(studio, reference.object.id),
    },
    method,
    results: mapped,
  });
}

/** The object's total atom count, when the studio can report it. */
function atomCountOf(studio: CommandStudio, id: string): number | null {
  const getAtoms = studio.getAtoms;
  if (getAtoms === undefined) return null;
  try {
    return getAtoms.call(studio, id).count;
  } catch {
    // A structure whose atoms cannot be read is still measurable; the count is
    // omitted rather than turning a successful alignment into an error.
    return null;
  }
}

function chainInclusion(result: MapModelMetricsResult): CommandJson {
  return result.perChainInclusion.map((entry) => ({ chain: entry.chain, inclusion: entry.inclusion }));
}

function qScoreValues(result: MapModelMetricsResult): CommandPayload {
  return {
    resolution: result.resolution,
    contourLevel: result.contourLevel,
    hydrogenMode: result.hydrogenMode,
    qScoreMean: result.qScoreMean,
    qScoreMedian: result.qScoreMedian,
    atomInclusion: result.atomInclusion,
    perChainInclusion: chainInclusion(result),
  };
}

function ccValues(result: MapModelMetricsResult): CommandPayload {
  return {
    resolution: result.resolution,
    contourLevel: result.contourLevel,
    hydrogenMode: result.hydrogenMode,
    ccMask: result.ccMask,
    ccBox: result.ccBox,
    ccVolume: result.ccVolume,
    ccPeaks: result.ccPeaks,
    ccMainChain: result.ccMainChain,
    ccSideChain: result.ccSideChain,
    atomInclusion: result.atomInclusion,
    perChainInclusion: chainInclusion(result),
    emringerScore: result.emringerScore,
    emringerScannedResidues: result.emringerScannedResidues,
  };
}

function comparisonValues(result: ComparisonMetricsResult): CommandPayload {
  return {
    alignedResidues: result.alignedResidues,
    caRmsd: result.caRmsd,
    backboneRmsd: result.backboneRmsd,
    heavyAtomRmsd: result.heavyAtomRmsd,
    allAtomRmsd: result.allAtomRmsd,
    lddtCa: result.lddtCa,
    lddtAllAtom: result.lddtAllAtom,
    oligoLddt: result.oligoLddt,
    gdtTs: result.gdtTs,
    gdtHa: result.gdtHa,
    maxSub: result.maxSub,
    dockq: result.dockq,
    dockqInterfaces: result.dockqInterfaces.map((entry) => ({
      refChainA: entry.refChainA,
      refChainB: entry.refChainB,
      mobChainA: entry.mobChainA,
      mobChainB: entry.mobChainB,
      dockq: entry.dockq,
      fnat: entry.fnat,
      fnonnat: entry.fnonnat,
      irmsd: entry.irmsd,
      lrmsd: entry.lrmsd,
      capriClass: entry.capriClass,
      nativeContacts: entry.nativeContacts,
    })),
  };
}

function fscValues(result: HalfMapFscResult): CommandPayload {
  return {
    res05A: result.res05A,
    res0143A: result.res0143A,
    resMasked0143A: result.resMasked0143A,
    resTrue0143A: result.resTrue0143A,
    phaseRandFreq: result.phaseRandFreq,
    // The full curve is a few dozen small numbers and is the honest answer to
    // "what is the half-map FSC?"; the resolution crossings alone lose the shape.
    shells: result.shells.map((shell) => ({
      shell: shell.shell,
      spatialFreq: shell.spatialFreq,
      resolutionA: shell.resolutionA,
      fscUnmasked: shell.fscUnmasked,
      fscMasked: shell.fscMasked,
      fscTrue: shell.fscTrue,
    })),
  };
}

function geometryValues(result: GeometryMetricsResult): CommandPayload {
  return {
    clashscore: result.clashscore,
    clashCount: result.clashCount,
    ramaEvaluated: result.ramaEvaluated,
    ramaFavoredPct: result.ramaFavoredPct,
    ramaAllowedPct: result.ramaAllowedPct,
    ramaOutliersPct: result.ramaOutliersPct,
    ramaOutlierResidues: result.ramaOutlierResidues.length,
    rotamerEvaluated: result.rotamerEvaluated,
    rotamerOutliersPct: result.rotamerOutliersPct,
    cbetaEvaluated: result.cbetaEvaluated,
    cbetaOutliers: result.cbetaOutliers,
    bondRmsz: result.bondRmsz,
    bondOutliers: result.bondOutliers,
    angleRmsz: result.angleRmsz,
    angleOutliers: result.angleOutliers,
    cisPeptides: result.cisPeptides,
    cisProlines: result.cisProlines,
    cisNonProlines: result.cisNonProlines,
    twistedPeptides: result.twistedPeptides,
    chainBreaks: result.chainBreaks,
    molprobityScore: result.molprobityScore,
    // The per-residue and full Rama plots are thousands of points; the summary
    // above is what a model can act on. Keep a short worst-clash list.
    worstClashes: result.worstClashes.slice(0, 10).map((clash) => ({
      labelA: clash.labelA,
      labelB: clash.labelB,
      distanceA: clash.distanceA,
      overlapA: clash.overlapA,
    })),
  };
}

function predictionValues(result: PredictionMetricsResult): CommandPayload {
  return {
    format: result.format,
    plddt: result.plddt === null
      ? null
      : {
          scaleNormalized: result.plddt.scaleNormalized,
          scoredCount: result.plddt.scoredCount,
          mean: result.plddt.mean,
          median: result.plddt.median,
          tiers: {
            veryHigh: result.plddt.tiers.veryHigh,
            confident: result.plddt.tiers.confident,
            low: result.plddt.tiers.low,
            veryLow: result.plddt.tiers.veryLow,
          },
          chains: result.plddt.chains.map((chain) => ({
            chainName: chain.chainName,
            residueCount: chain.residueCount,
            scoredCount: chain.scoredCount,
            mean: chain.mean,
            median: chain.median,
          })),
        },
    ptm: result.ptm,
    iptm: result.iptm,
    rankingConfidence: result.rankingConfidence,
    pdockq: result.pdockq,
    pdockq2: result.pdockq2,
    ipsae: result.ipsae,
    interfaces: result.interfaces.map((entry) => ({
      chainA: entry.chainA,
      chainB: entry.chainB,
      chainPairIptm: entry.chainPairIptm,
      pdockq: entry.pdockq,
      pdockq2: entry.pdockq2,
      ipsae: entry.ipsae,
      contactCount: entry.contactCount,
      meanInterfacePlddt: entry.meanInterfacePlddt,
      meanInterfacePae: entry.meanInterfacePae,
    })),
    domains: result.domains.map((domain) => ({
      id: domain.id,
      ranges: domain.ranges.map((range) => [range[0], range[1]]),
      residueCount: domain.residueCount,
      meanIntraPae: domain.meanIntraPae,
    })),
    // A hand-built projection, not `result.reported`: the engine's interface is
    // a class-shaped record and JSON.stringify is not the contract here.
    reported: result.reported === undefined
      ? null
      : {
          ptm: result.reported.ptm ?? null,
          iptm: result.reported.iptm ?? null,
          rankingScore: result.reported.rankingScore ?? null,
          fractionDisordered: result.reported.fractionDisordered ?? null,
          hasClash: result.reported.hasClash ?? null,
          chainPairIptm: result.reported.chainPairIptm?.map((row) => [...row]) ?? null,
        },
    // `perResidue*` and `paeHeatmap` are deliberately omitted: they are large
    // typed arrays, meaningless as a JSON bulk, and the summary is the answer.
  };
}

/** Plain number array from a typed array, keeping the engine's numbers intact. */
function numberArray(values: ArrayLike<number>): number[] {
  return Array.from(values, (value) => Number(value));
}

/**
 * Project one trajectory analysis into bounded JSON.
 *
 * The frame curves (times / RMSD / Rg) are at most 200 points each. The
 * per-residue RMSF profile is stride-sampled to at most 512 points so a large
 * complex cannot exceed the command-result node budget; the overall mean and
 * max stay exact, and the metadata reports whether sampling occurred.
 */
function trajectoryValues(result: TrajectoryAnalysisResult): CommandPayload {
  const count = result.rmsf.length;
  const stride = Math.max(1, Math.ceil(count / TRAJECTORY_ANALYSIS_MAX_PROFILE_POINTS));
  let sum = 0;
  let max = 0;
  for (let index = 0; index < count; index += 1) {
    const value = Number(result.rmsf[index] ?? 0);
    sum += value;
    if (value > max) max = value;
  }
  const points: CommandJson = [];
  for (let index = 0; index < count; index += stride) {
    const residue = result.residues[index];
    points.push({
      residueIndex: residue?.residueIndex ?? index,
      chainId: residue?.chainId ?? "",
      authSeqId: residue?.authSeqId ?? null,
      compId: residue?.compId ?? "",
      rmsf: Number(result.rmsf[index] ?? 0),
    });
  }
  return {
    framesAnalyzed: result.frameCount,
    frameIndices: [...result.frameIndices],
    traceAtomCount: result.atomCount,
    timesPs: numberArray(result.timesPs),
    rmsd: numberArray(result.rmsd),
    rg: numberArray(result.rg),
    rmsf: {
      count,
      mean: count === 0 ? 0 : sum / count,
      max,
      stride,
      sampled: points.length < count,
      points,
    },
    // Pairwise RMSD is a frameCount² matrix and is deliberately not requested:
    // the curves and the RMSF profile are what a measurement call can carry.
    pairwiseRmsd: result.pairwiseRmsd === null ? null : "omitted (request pairwise in the viewer)",
    backend: result.backend,
    adapterName: result.adapterName,
    elapsedMs: result.elapsedMs,
  };
}

export interface CommandPollOptions {
  readonly sessionId: string;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
  readonly routeUrl?: (route: string) => string;
}

/**
 * One command poll.
 *
 * @returns the command, or `null` when the host's hold expired with nothing to
 * push. A command whose shape this half does not recognise is dropped with a
 * warning: the wire is ours, so that means a version skew, and throwing would
 * put the loop into a retry storm.
 */
export async function pollCommand(options: CommandPollOptions): Promise<StudioCommand | null> {
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const routeUrl = options.routeUrl ?? pluginRouteUrl;

  const url = new URL(routeUrl(COMMAND_ROUTE));
  url.searchParams.set("sessionId", options.sessionId);

  const response = await doFetch(url.toString(), {
    method: "GET",
    credentials: "same-origin",
    headers: { accept: "application/json" },
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  if (!response.ok) {
    throw new Error(`dsh-bioviewer: the command poll failed with HTTP ${response.status}`);
  }

  const body = (await response.json()) as { ok?: unknown; value?: { command?: unknown } };
  if (body?.ok !== true) throw new Error("dsh-bioviewer: the command poll returned an error envelope");

  const command = body.value?.command;
  if (command === null || command === undefined) return null;
  const parsed = parseCommand(command);
  if (parsed === undefined) {
    console.warn("[dsh-bioviewer] ignoring an analysis command with an unrecognised shape", command);
    return null;
  }
  return parsed;
}

export interface CommandSubmitOptions {
  readonly sessionId: string;
  readonly result: CommandResult;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
  readonly routeUrl?: (route: string) => string;
}

/**
 * Post one result back to the waiting tool.
 *
 * @returns `true` when a waiting tool took it. `false` means the tool already
 * stopped waiting (it timed out, or the call was cancelled) — a race, not told
 * as an error, though the loop warns because the numbers were computed for
 * nothing.
 * @throws on a transport failure or a non-`ok` envelope, so the loop can report
 * it without killing the poller.
 */
export async function submitCommandResult(options: CommandSubmitOptions): Promise<boolean> {
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const routeUrl = options.routeUrl ?? pluginRouteUrl;

  const response = await doFetch(routeUrl(RESULT_ROUTE), {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ sessionId: options.sessionId, result: options.result }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  if (!response.ok) {
    throw new Error(`dsh-bioviewer: the result post failed with HTTP ${response.status}`);
  }

  const body = (await response.json()) as { ok?: unknown; value?: { accepted?: unknown } };
  if (body?.ok !== true) throw new Error("dsh-bioviewer: the result post returned an error envelope");

  const accepted = body.value?.accepted === true;
  if (!accepted) {
    console.warn("[dsh-bioviewer] the analysis result arrived after its tool call stopped waiting");
  }
  return accepted;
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

export interface AgentCommandLoopOptions {
  /** The active session, or undefined while none is mounted. */
  readonly getSessionId: () => string | undefined;
  /** Subscribe to sidebar state changes (used to notice a session switch). */
  readonly subscribeSession: (listener: () => void) => () => void;
  /** The live studio for a session; defaults to the newest registered one. */
  readonly getStudio?: (sessionId: string) => StudioLike | undefined;
  readonly fetchImpl?: typeof fetch;
  readonly routeUrl?: (route: string) => string;
  /** Reports transport failures; the loop keeps running. */
  readonly onError?: (error: unknown) => void;
  readonly retryDelayMs?: number;
  readonly maxRetryDelayMs?: number;
  /**
   * Floor on the interval between polls that returned nothing.
   *
   * Same guard as the open loop: the host normally holds a poll for ~25 s, but
   * nothing enforces that, and a proxy that answers early must not turn this
   * into a hot request loop.
   */
  readonly minPollIntervalMs?: number;
}

/**
 * Start receiving and answering agent analysis commands.
 *
 * @returns a disposer that stops the loop and releases the in-flight poll.
 */
export function startAgentCommands(options: AgentCommandLoopOptions): () => void {
  const retryDelay = options.retryDelayMs ?? 1_000;
  const maxRetryDelay = options.maxRetryDelayMs ?? 15_000;
  const minPollInterval = options.minPollIntervalMs ?? 250;
  const stopped = new AbortController();

  const studioFor: (sessionId: string) => StudioLike | undefined =
    options.getStudio ?? ((sessionId) => latestStudio(sessionId)?.studio);

  // Reading the session id or the studio registry must never throw out of the
  // loop: both walk services the host owns, and one bad call would otherwise
  // kill the poller for the rest of the page's life.
  const readSessionId = (): string | undefined => {
    try {
      return options.getSessionId();
    } catch (error) {
      options.onError?.(error);
      return undefined;
    }
  };
  const readStudio = (sessionId: string): CommandStudio | undefined => {
    try {
      const studio = studioFor(sessionId);
      return studio === undefined ? undefined : commandStudioOf(studio);
    } catch (error) {
      options.onError?.(error);
      return undefined;
    }
  };

  let sessionId = readSessionId();
  let inFlight: AbortController | undefined;

  // Held as `unknown`: the disposer comes from the host, and a value that is
  // not a function must not turn teardown into a throw after apply() succeeded.
  let unsubscribe: unknown = () => {};
  try {
    unsubscribe = options.subscribeSession(() => {
      const next = readSessionId();
      if (next === sessionId) return;
      sessionId = next;
      // Drop the poll for the session we just left: its command would be
      // answered with another conversation's objects.
      inFlight?.abort();
    });
  } catch (error) {
    options.onError?.(error);
  }

  void (async () => {
    let backoff = 0;
    while (!stopped.signal.aborted) {
      // Re-read the id every iteration: `subscribeSession` is not a guaranteed
      // notification, so a session restored before this loop started would leave
      // it polling a stale id while the host parks every request. See the same
      // note in `agent-opens.ts`.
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
        const command = await pollCommand({
          sessionId: current,
          signal: controller.signal,
          ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
          ...(options.routeUrl === undefined ? {} : { routeUrl: options.routeUrl }),
        });
        backoff = 0;
        if (command !== null) {
          const result = await executeCommand(readStudio(current), command);
          // The POST is tied to the loop, not to the poll: a session switch
          // aborts the poll on purpose, but the answer to a command we already
          // received is still worth delivering.
          try {
            await submitCommandResult({
              sessionId: current,
              result,
              signal: stopped.signal,
              ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
              ...(options.routeUrl === undefined ? {} : { routeUrl: options.routeUrl }),
            });
          } catch (error) {
            if (!stopped.signal.aborted) options.onError?.(error);
          }
          // No poll floor after an answer: a command may already be queued, and
          // the waiting tool's budget is ticking.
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
    if (typeof unsubscribe === "function") (unsubscribe as () => void)();
    stopped.abort();
  };
}
