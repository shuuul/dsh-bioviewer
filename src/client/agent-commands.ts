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
  CrosslinksEvaluationResult,
  DaqMetricsResult,
  DetectInteractionsOptions,
  DetectPocketsResult,
  FindWatersResult,
  FitToMapResult,
  GeometryMetricsResult,
  HalfMapFscResult,
  InteractionsState,
  LoadDockingPosesResult,
  MapModelMetricsResult,
  MorphStructuresResult,
  PredictionMetricsResult,
  StructureSasaResult,
  SuperpositionResult,
  TrajectoryAnalysisOptions,
  TrajectoryAnalysisResult,
  VolumeMeasureSummary,
} from "@molstudio/core";
import {
  ANALYZE_REQUIREMENTS,
  commandFailure,
  commandSuccess,
  MEASURE_REQUIREMENTS,
  parseCommand,
  TRAJECTORY_ANALYSIS_MAX_FRAMES,
  TRAJECTORY_ANALYSIS_MAX_PROFILE_POINTS,
  type AlignCommand,
  type AnalyzeCommand,
  type CommandJson,
  type CommandPayload,
  type CommandResult,
  type CrosslinksCommand,
  type DockingCommand,
  type FitCommand,
  type InteractionsCommand,
  type MeasureCommand,
  type MorphCommand,
  type StudioCommand,
} from "../shared/commands";
import {
  resolveStudioObject,
  type StudioLike,
  type StudioObjectMatch,
  type StudioObjectSummary,
} from "./load";
import { detectBioFile } from "../shared/formats";
import { latestStudio } from "./studios";
import { pluginRouteUrl } from "./transport";

/** Our host routes, written without a leading slash (see `./transport.ts`). */
export const COMMAND_ROUTE = "bioviewer/command";
export const RESULT_ROUTE = "bioviewer/result";

/** Raw file reader injected for commands that load ligand/crosslink files by path. */
export type CommandReadFile = (
  path: string,
  signal?: AbortSignal,
) => Promise<{ readonly bytes: Uint8Array; readonly gzip: boolean }>;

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
  measureStructureSasa?(
    structureId: string,
    options?: { probeRadiusA?: number; nPoints?: number; includeWater?: boolean; includeHydrogens?: boolean },
  ): Promise<StructureSasaResult>;
  measureVolume?(
    volumeId: string,
    options?: { isoSigma?: number; isoAbsolute?: number; proteinDensityDaPerA3?: number },
  ): Promise<VolumeMeasureSummary>;
  detectPockets?(
    structureId: string,
    options?: { gridSpacingA?: number; probeRadiusA?: number; minBurial?: number; minVolumeA3?: number; maxPockets?: number; showMarkers?: boolean },
  ): Promise<DetectPocketsResult>;
  findWaters?(
    structureId: string,
    volumeId: string,
    options?: { sigmaThreshold?: number; minDistA?: number; maxDistA?: number; minPeakSepA?: number; maxPeaks?: number; showMarkers?: boolean },
  ): Promise<FindWatersResult>;
  checkWaters?(
    structureId: string,
    options?: { maxBFactor?: number; minDistA?: number; maxHBondDistA?: number; volumeId?: string; minSigma?: number },
  ): Promise<{
    structureId: string;
    volumeId?: string;
    totalWaters: number;
    flaggedCount: number;
    meanBFactor: number | null;
    issues: readonly {
      chain: string;
      residueNumber: number;
      residueName: string;
      position: readonly number[];
      bFactor: number | null;
      nearestDistA: number | null;
      nearestPolarDistA: number | null;
      densitySigma: number | null;
      flags: readonly string[];
    }[];
  }>;
  evaluateDaqMetrics?(structureId: string, volumeId: string): Promise<DaqMetricsResult>;
  detectInteractions?(id: string, options?: DetectInteractionsOptions): Promise<InteractionsState>;
  detectDockingInteractions?(
    receptorId: string,
    ligandId: string,
    options?: DetectInteractionsOptions,
  ): Promise<InteractionsState>;
  fitToMap?(
    referenceVolumeId: string,
    targetId: string,
    options?: { applyBest?: boolean },
  ): Promise<FitToMapResult>;
  morphStructures?(
    structureIds: readonly string[],
    options?: { frames?: number; method?: "corkscrew" | "linear"; easing?: "sine" | "linear"; label?: string },
  ): Promise<MorphStructuresResult>;
  loadDockingPoses?(options: {
    data: string | Uint8Array;
    label: string;
    format?: "pdbqt" | "sdf";
    receptorId?: string;
    showInteractions?: boolean;
  }): Promise<LoadDockingPosesResult>;
  loadCrosslinks?(
    structureId: string,
    input: string,
    options?: { maxDistanceA?: number; label?: string; showMarkers?: boolean },
  ): Promise<CrosslinksEvaluationResult>;
  remove?(id: string): Promise<void>;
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
  readFile?: CommandReadFile,
): Promise<CommandResult> {
  try {
    if (studio === undefined) return commandFailure(command.id, "no-client", NO_STUDIO_MESSAGE);
    switch (command.kind) {
      case "measure":
        return await executeMeasure(studio, command);
      case "align":
        return await executeAlign(studio, command);
      case "analyze":
        return await executeAnalyze(studio, command);
      case "interactions":
        return await executeInteractions(studio, command);
      case "fit":
        return await executeFit(studio, command);
      case "morph":
        return await executeMorph(studio, command);
      case "docking":
        return await executeDocking(studio, command, readFile);
      case "crosslinks":
        return await executeCrosslinks(studio, command, readFile);
    }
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

/** Cap on returned interaction contacts; the engine may keep many more. */
const INTERACTION_CONTACT_LIMIT = 200;
/** Caps on the larger analysis arrays so the result stays valid command JSON. */
const ANALYSIS_ARRAY_LIMIT = 24;
const POCKET_LIMIT = 20;
const FIT_POSE_LIMIT = 10;
const MORPH_RMSD_LIMIT = 64;
const DOCKING_POSE_LIMIT = 32;
const CROSSLINK_LIMIT = 50;

async function executeAnalyze(studio: CommandStudio, command: AnalyzeCommand): Promise<CommandResult> {
  const requirement = ANALYZE_REQUIREMENTS[command.metric];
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
    case "sasa": {
      const measure = studio.measureStructureSasa;
      if (measure === undefined) return missingMethod(command, "measureStructureSasa");
      const result = await measure.call(studio, resolved[0]!.object.id);
      values = {
        totalA2: result.totalA2,
        polarA2: result.polarA2,
        apolarA2: result.apolarA2,
        probeRadiusA: result.probeRadiusA,
        nPoints: result.nPoints,
        atomCount: result.atomCount,
        groupsTotal: result.groups.length,
        groups: result.groups.slice(0, ANALYSIS_ARRAY_LIMIT).map((group) => ({
          groupId: group.groupId,
          label: group.label,
          kind: group.kind,
          totalA2: group.totalA2,
          polarA2: group.polarA2,
          apolarA2: group.apolarA2,
          isolatedA2: group.isolatedA2,
          atomCount: group.atomCount,
        })),
        groupsTruncated: result.groups.length > ANALYSIS_ARRAY_LIMIT,
        interfacesTotal: result.interfaces.length,
        interfaces: result.interfaces.slice(0, ANALYSIS_ARRAY_LIMIT).map((entry) => ({
          groupA: entry.groupA,
          groupB: entry.groupB,
          labelA: entry.labelA,
          labelB: entry.labelB,
          bsaA2: entry.bsaA2,
          deltaSasaA2: entry.deltaSasaA2,
          buriedAA2: entry.buriedAA2,
          buriedBA2: entry.buriedBA2,
        })),
        interfacesTruncated: result.interfaces.length > ANALYSIS_ARRAY_LIMIT,
        // perResidueA2 is deliberately omitted: a large complex has one number
        // per residue, and the totals/groups are the actionable summary.
      };
      break;
    }
    case "volume": {
      const measure = studio.measureVolume;
      if (measure === undefined) return missingMethod(command, "measureVolume");
      const result = await measure.call(studio, resolved[0]!.object.id);
      values = {
        volumeId: result.volumeId,
        isoSigma: result.isoSigma,
        isoAbsolute: result.isoAbsolute,
        voxelCount: result.voxelCount,
        totalVoxels: result.totalVoxels,
        voxelVolumeA3: result.voxelVolumeA3,
        volumeA3: result.volumeA3,
        surfaceAreaA2: result.surfaceAreaA2,
        integratedDensity: result.integratedDensity,
        proteinDensityDaPerA3: result.proteinDensityDaPerA3,
        estimatedMwKda: result.estimatedMwKda,
      };
      break;
    }
    case "pockets": {
      const detect = studio.detectPockets;
      if (detect === undefined) return missingMethod(command, "detectPockets");
      const result = await detect.call(studio, resolved[0]!.object.id);
      values = {
        spacingA: result.spacingA,
        markerObjectId: result.markerObjectId ?? null,
        pocketsTotal: result.pockets.length,
        pocketsTruncated: result.pockets.length > POCKET_LIMIT,
        pockets: result.pockets.slice(0, POCKET_LIMIT).map((pocket) => ({
          rank: pocket.rank,
          volumeA3: pocket.volumeA3,
          center: [...pocket.center],
          radiusA: pocket.radiusA,
          enclosure: pocket.enclosure,
          hydrophobicFraction: pocket.hydrophobicFraction,
          druggability: pocket.druggability,
          voxelCount: pocket.voxelCount,
          liningResiduesTotal: pocket.liningResidues.length,
          liningResidues: pocket.liningResidues.slice(0, ANALYSIS_ARRAY_LIMIT).map((residue) => ({
            chain: residue.chain,
            residueName: residue.residueName,
            residueNumber: residue.residueNumber,
            insertionCode: residue.insertionCode ?? null,
            residueIndex: residue.residueIndex,
          })),
        })),
      };
      break;
    }
    case "waters": {
      const find = studio.findWaters;
      if (find === undefined) return missingMethod(command, "findWaters");
      const result = await find.call(studio, resolved[0]!.object.id, resolved[1]!.object.id);
      values = {
        mapMean: result.mapMean,
        mapSigma: result.mapSigma,
        markerObjectId: result.markerObjectId ?? null,
        peaksTotal: result.peaks.length,
        peaksTruncated: result.peaks.length > POCKET_LIMIT,
        peaks: result.peaks.slice(0, POCKET_LIMIT).map((peak) => ({
          rank: peak.rank,
          position: [...peak.position],
          value: peak.value,
          sigma: peak.sigma,
          nearestDistA: peak.nearestDistA,
          nearestAtomLabel: peak.nearestAtomLabel,
        })),
      };
      break;
    }
    case "water-check": {
      const check = studio.checkWaters;
      if (check === undefined) return missingMethod(command, "checkWaters");
      const result = await check.call(studio, resolved[0]!.object.id);
      values = {
        structureId: result.structureId,
        volumeId: result.volumeId ?? null,
        totalWaters: result.totalWaters,
        flaggedCount: result.flaggedCount,
        meanBFactor: result.meanBFactor,
        issuesTotal: result.issues.length,
        issuesTruncated: result.issues.length > CROSSLINK_LIMIT,
        issues: result.issues.slice(0, CROSSLINK_LIMIT).map((issue) => ({
          chain: issue.chain,
          residueNumber: issue.residueNumber,
          residueName: issue.residueName,
          position: [...issue.position],
          bFactor: issue.bFactor,
          nearestDistA: issue.nearestDistA,
          nearestPolarDistA: issue.nearestPolarDistA,
          densitySigma: issue.densitySigma,
          flags: [...issue.flags],
        })),
      };
      break;
    }
    case "daq": {
      const evaluate = studio.evaluateDaqMetrics;
      if (evaluate === undefined) return missingMethod(command, "evaluateDaqMetrics");
      const result = await evaluate.call(studio, resolved[0]!.object.id, resolved[1]!.object.id);
      values = {
        mode: result.mode,
        backend: result.backend,
        adapterName: result.adapterName,
        pointCount: result.pointCount,
        halfWindow: result.halfWindow,
        radius: result.radius,
        daqAaMean: result.daqAaMean,
        daqAaMedian: result.daqAaMedian,
        daqCaMean: result.daqCaMean,
        daqCaMedian: result.daqCaMedian,
        daqSsMean: result.daqSsMean,
        daqSsMedian: result.daqSsMedian,
        scoredResidues: result.scoredResidues,
        elapsedMs: result.elapsedMs,
      };
      break;
    }
  }
  if (values === undefined) {
    return commandFailure(command.id, "bad-request", `Unknown analysis "${String(command.metric)}".`);
  }
  return commandSuccess(command.id, {
    metric: command.metric,
    objects: objectsPayload(resolved),
    values,
  });
}

async function executeInteractions(
  studio: CommandStudio,
  command: InteractionsCommand,
): Promise<CommandResult> {
  const target = resolveStudioObject(studio, command.target, "structure");
  if (!target.ok) return lookupFailure(studio, command, command.target, "structure", target);
  const options: DetectInteractionsOptions = {};
  if (command.scope !== undefined) options.scope = command.scope;
  if (command.kinds !== undefined) options.kinds = [...command.kinds];
  if (command.maxInteractions !== undefined) options.maxInteractions = command.maxInteractions;

  const resolved: ResolvedObject[] = [
    { role: "receptor", requested: command.target, object: target.object },
  ];
  let state: InteractionsState;
  if (command.ligand !== undefined) {
    const ligand = resolveStudioObject(studio, command.ligand, "structure");
    if (!ligand.ok) return lookupFailure(studio, command, command.ligand, "structure", ligand);
    resolved.push({ role: "ligand", requested: command.ligand, object: ligand.object });
    const detect = studio.detectDockingInteractions;
    if (detect === undefined) return missingMethod(command, "detectDockingInteractions");
    state = await detect.call(studio, target.object.id, ligand.object.id, options);
  } else {
    const detect = studio.detectInteractions;
    if (detect === undefined) return missingMethod(command, "detectInteractions");
    state = await detect.call(studio, target.object.id, options);
  }
  return commandSuccess(command.id, {
    objects: objectsPayload(resolved),
    interactions: interactionsSummary(state),
  });
}

/** Project the live interaction state into bounded, location-free JSON. */
function interactionsSummary(state: InteractionsState): CommandPayload {
  const contacts = state.contacts.slice(0, INTERACTION_CONTACT_LIMIT);
  return {
    objectId: state.objectId,
    receptorId: state.receptorId ?? null,
    scope: state.scope,
    visible: state.visible,
    showLabels: state.showLabels,
    enabledKinds: [...state.enabledKinds],
    counts: { ...state.counts },
    totalContacts: state.contacts.length,
    contactsTruncated: state.contacts.length > INTERACTION_CONTACT_LIMIT,
    contacts: contacts.map((contact) => ({
      id: contact.id,
      kind: contact.kind,
      subtype: contact.subtype ?? null,
      distanceA: contact.distance,
      angleDeg: contact.angleDeg ?? null,
      a: {
        chain: contact.a.chain,
        residueName: contact.a.residueName,
        residueNumber: contact.a.residueNumber,
        atomName: contact.a.atomName,
        residueIndex: contact.a.residueIndex,
      },
      b: {
        chain: contact.b.chain,
        residueName: contact.b.residueName,
        residueNumber: contact.b.residueNumber,
        atomName: contact.b.atomName,
        residueIndex: contact.b.residueIndex,
      },
    })),
  };
}

async function executeFit(studio: CommandStudio, command: FitCommand): Promise<CommandResult> {
  const volume = resolveStudioObject(studio, command.volume, "volume");
  if (!volume.ok) return lookupFailure(studio, command, command.volume, "volume", volume);
  const target = resolveStructureOrVolume(studio, command.target);
  if (!target.ok) return lookupFailure(studio, command, command.target, "structure or volume", target);
  const fit = studio.fitToMap;
  if (fit === undefined) return missingMethod(command, "fitToMap");
  const applyBest = command.applyBest ?? true;
  const result = await fit.call(studio, volume.object.id, target.object.id, { applyBest });
  return commandSuccess(command.id, {
    objects: objectsPayload([
      { role: "volume", requested: command.volume, object: volume.object },
      { role: "target", requested: command.target, object: target.object },
    ]),
    applyBest,
    result: {
      backend: result.backend,
      adapterName: result.adapterName,
      gridDim: result.gridDim,
      rotationCount: result.rotationCount,
      elapsedMs: result.elapsedMs,
      posesTotal: result.poses.length,
      posesTruncated: result.poses.length > FIT_POSE_LIMIT,
      poses: result.poses.slice(0, FIT_POSE_LIMIT).map((pose) => ({
        rank: pose.rank,
        euler: [...pose.euler],
        translation: [...pose.translation],
        matrix: [...pose.matrix],
        score: pose.score,
        zScore: pose.zScore,
        cc: pose.cc,
        pcc: pose.pcc,
        overlap: pose.overlap,
      })),
    },
  });
}

function resolveStructureOrVolume(
  studio: Pick<CommandStudio, "getSnapshot">,
  label: string,
): StudioObjectMatch {
  const asStructure = resolveStudioObject(studio, label, "structure");
  const asVolume = resolveStudioObject(studio, label, "volume");
  if (asStructure.ok && asVolume.ok) {
    return { ok: false, reason: "ambiguous", candidates: [asStructure.object, asVolume.object] };
  }
  if (asStructure.ok) return asStructure;
  if (asVolume.ok) return asVolume;
  if (asStructure.reason === "unavailable" || asVolume.reason === "unavailable") {
    return { ok: false, reason: "unavailable", candidates: [] };
  }
  const candidates = [...new Map(
    [...asStructure.candidates, ...asVolume.candidates].map((object) => [object.id, object]),
  ).values()];
  if (asStructure.reason === "wrong-kind" && asVolume.reason === "wrong-kind") {
    return { ok: false, reason: "wrong-kind", candidates };
  }
  if (asStructure.reason === "ambiguous" || asVolume.reason === "ambiguous") {
    return { ok: false, reason: "ambiguous", candidates };
  }
  return asStructure.reason === "missing" ? asVolume : asStructure;
}

async function executeMorph(studio: CommandStudio, command: MorphCommand): Promise<CommandResult> {
  const from = resolveStudioObject(studio, command.from, "structure");
  if (!from.ok) return lookupFailure(studio, command, command.from, "structure", from);
  const to = resolveStudioObject(studio, command.to, "structure");
  if (!to.ok) return lookupFailure(studio, command, command.to, "structure", to);
  const morph = studio.morphStructures;
  if (morph === undefined) return missingMethod(command, "morphStructures");
  const options: { frames?: number; method?: "corkscrew" | "linear"; easing?: "sine" | "linear"; label?: string } = {};
  if (command.frames !== undefined) options.frames = command.frames;
  if (command.method !== undefined) options.method = command.method;
  if (command.easing !== undefined) options.easing = command.easing;
  if (command.label !== undefined) options.label = command.label;
  const result = await morph.call(studio, [from.object.id, to.object.id], options);
  return commandSuccess(command.id, {
    objects: objectsPayload([
      { role: "from", requested: command.from, object: from.object },
      { role: "to", requested: command.to, object: to.object },
    ]),
    result: {
      objectId: result.objectId,
      label: result.label,
      frameCount: result.frameCount,
      matchedAtoms: result.matchedAtoms,
      matchedResidues: result.matchedResidues,
      pairRmsdsTotal: result.pairRmsds.length,
      pairRmsdsTruncated: result.pairRmsds.length > MORPH_RMSD_LIMIT,
      pairRmsds: result.pairRmsds.slice(0, MORPH_RMSD_LIMIT),
      method: result.method,
      backend: result.backend,
      elapsedMs: result.elapsedMs,
    },
  });
}

async function executeDocking(
  studio: CommandStudio,
  command: DockingCommand,
  readFile?: CommandReadFile,
): Promise<CommandResult> {
  if (readFile === undefined) {
    return commandFailure(command.id, "unsupported", "This host cannot read the ligand file for docking.");
  }
  const receptor = resolveStudioObject(studio, command.receptor, "structure");
  if (!receptor.ok) return lookupFailure(studio, command, command.receptor, "structure", receptor);
  const load = studio.loadDockingPoses;
  if (load === undefined) return missingMethod(command, "loadDockingPoses");
  const detected = detectBioFile(command.ligand);
  const format = command.format
    ?? (detected?.format.id === "pdbqt" || detected?.format.id === "sdf" ? detected.format.id : undefined);
  if (format === undefined) {
    return commandFailure(
      command.id,
      "bad-request",
      `"${command.ligand}" is not a PDBQT or SDF docking-pose file; pass format to override.`,
    );
  }
  const read = await readFile(command.ligand);
  const label = command.label?.trim() || `Docking: ${detected?.baseName ?? command.ligand}`;
  // Replacement is label+kind, exactly like the structure/volume loaders.
  // The receptor itself is never removed even if a caller picks its label.
  if (studio.remove !== undefined) {
    for (const object of [...studio.getSnapshot().objects]) {
      if (object.id === receptor.object.id) continue;
      if (object.label === label && (object.kind === undefined || object.kind === "structure")) {
        await studio.remove(object.id);
      }
    }
  }
  const result = await load.call(studio, {
    data: new TextDecoder().decode(read.bytes),
    label,
    format,
    receptorId: receptor.object.id,
    showInteractions: command.showInteractions ?? true,
  });
  return commandSuccess(command.id, {
    objects: objectsPayload([
      { role: "receptor", requested: command.receptor, object: receptor.object },
      {
        role: "ligand",
        requested: command.ligand,
        object: { id: result.objectId, label: result.label, kind: "structure" },
      },
    ]),
    result: {
      objectId: result.objectId,
      label: result.label,
      format: result.format,
      posesTotal: result.poses.length,
      posesTruncated: result.poses.length > DOCKING_POSE_LIMIT,
      poses: result.poses.slice(0, DOCKING_POSE_LIMIT).map((pose) => ({
        index: pose.index,
        rank: pose.rank,
        name: pose.name,
        affinityKcalMol: pose.affinityKcalMol,
        rmsdLb: pose.rmsdLb,
        rmsdUb: pose.rmsdUb,
        cnnScore: pose.cnnScore,
        cnnAffinity: pose.cnnAffinity,
      })),
      interactions: result.interactions === null ? null : interactionsSummary(result.interactions),
    },
  });
}

async function executeCrosslinks(
  studio: CommandStudio,
  command: CrosslinksCommand,
  readFile?: CommandReadFile,
): Promise<CommandResult> {
  if (readFile === undefined) {
    return commandFailure(command.id, "unsupported", "This host cannot read the crosslink restraint file.");
  }
  const structure = resolveStudioObject(studio, command.structure, "structure");
  if (!structure.ok) return lookupFailure(studio, command, command.structure, "structure", structure);
  const load = studio.loadCrosslinks;
  if (load === undefined) return missingMethod(command, "loadCrosslinks");
  const read = await readFile(command.path);
  const result = await load.call(studio, structure.object.id, new TextDecoder().decode(read.bytes), {
    ...(command.maxDistanceA === undefined ? {} : { maxDistanceA: command.maxDistanceA }),
    ...(command.label === undefined ? {} : { label: command.label }),
    ...(command.showMarkers === undefined ? {} : { showMarkers: command.showMarkers }),
  });
  return commandSuccess(command.id, {
    objects: objectsPayload([
      { role: "structure", requested: command.structure, object: structure.object },
    ]),
    result: {
      structureId: result.structureId,
      label: result.label,
      maxDistanceA: result.maxDistanceA,
      total: result.total,
      resolved: result.resolved,
      unresolved: result.unresolved,
      satisfied: result.satisfied,
      violated: result.violated,
      violationRatePct: result.violationRatePct,
      meanDistanceA: result.meanDistanceA,
      maxObservedDistanceA: result.maxObservedDistanceA,
      markerObjectId: result.markerObjectId ?? null,
      linksTotal: result.links.length,
      linksTruncated: result.links.length > CROSSLINK_LIMIT,
      links: result.links.slice(0, CROSSLINK_LIMIT).map((link) => ({
        index: link.index,
        label: link.label,
        a: {
          modelNumber: link.a.modelNumber ?? null,
          chain: link.a.chain,
          residueNumber: link.a.residueNumber,
          insertionCode: link.a.insertionCode ?? null,
          atomName: link.a.atomName,
        },
        b: {
          modelNumber: link.b.modelNumber ?? null,
          chain: link.b.chain,
          residueNumber: link.b.residueNumber,
          insertionCode: link.b.insertionCode ?? null,
          atomName: link.b.atomName,
        },
        distanceA: link.distanceA,
        maxDistanceA: link.maxDistanceA,
        satisfied: link.satisfied,
      })),
    },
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
  /** Raw reader for commands that reference ligand/restraint files by path. */
  readonly readFile?: CommandReadFile;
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
          const result = await executeCommand(readStudio(current), command, options.readFile);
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
