/**
 * The wire contract for **agent analysis commands**.
 *
 * `bio_open` / `bio_add` are one-way: the host queues an `OpenRequest` and the
 * sidebar long-polls it. `bio_measure` / `bio_align` need an answer, so they use
 * the same transport shape in both directions: the tool parks a request on
 * `GET /bioviewer/command`, the client executes it against the live MolStudio
 * and POSTs a {@link CommandResult} back to `POST /bioviewer/result`.
 *
 * This module is the whole contract: a discriminated command envelope, the
 * result envelope with its error codes, and pure parse helpers. It is
 * deliberately dependency-free (no DOM, no cordis, no `@molstudio/core`) so the
 * host half, the client half and the tests all import the same definitions
 * instead of three approximations of them.
 *
 * Objects are addressed by **label** on the wire: labels are what the open
 * tools report back to the model, while Mol* ids are per-client and mean
 * nothing across the boundary.
 *
 * @module dsh-bioviewer/shared/commands
 */

/** The two questions the agent can ask the live studio. */
export const COMMAND_KINDS = ["measure", "align"] as const;
export type CommandKind = (typeof COMMAND_KINDS)[number];

/** Every metric `bio_measure` accepts. */
export const MEASURE_METRICS = [
  "qscore",
  "cc",
  "dockq",
  "fsc",
  "geometry",
  "prediction",
  "trajectory",
] as const;
export type MeasureMetric = (typeof MEASURE_METRICS)[number];

/**
 * Frame cap for the `trajectory` metric (the analysis engine's `maxFrames`).
 * A result crosses the command wire as JSON and `parseCommandResult` bounds
 * the node count, so an unbounded per-frame trace would make the answer
 * unreadable and eventually be rejected; the first 200 frames cover typical
 * MD previews, and the per-residue RMSF profile is sampled to stay bounded.
 */
export const TRAJECTORY_ANALYSIS_MAX_FRAMES = 200;

/** Per-residue RMSF points returned by the `trajectory` metric at most. */
export const TRAJECTORY_ANALYSIS_MAX_PROFILE_POINTS = 512;

/** The superposition methods `MolStudio.superposeStructures` accepts. */
export const ALIGN_METHODS = ["us-align", "tm-align", "sequence"] as const;
export type AlignMethod = (typeof ALIGN_METHODS)[number];

/** The object kinds a metric needs, in the order its labels are given. */
export type CommandObjectKind = "structure" | "volume";

/** How one metric's labels are interpreted. */
export interface MeasureRequirement {
  /** The kind each positional label must resolve to. */
  readonly kinds: readonly CommandObjectKind[];
  /** The role name reported back for each label (`"structure"`, `"halfMap1"`, …). */
  readonly roles: readonly string[];
}

/**
 * The single source of truth for metric arity and object kinds.
 *
 * The host uses it to reject an impossible call before parking anything; the
 * client uses it to resolve labels to the right kind and to explain a mismatch.
 * Both halves therefore agree on what `qscore` means without restating it.
 */
export const MEASURE_REQUIREMENTS: Readonly<Record<MeasureMetric, MeasureRequirement>> = {
  qscore: { kinds: ["structure", "volume"], roles: ["structure", "volume"] },
  cc: { kinds: ["structure", "volume"], roles: ["structure", "volume"] },
  dockq: { kinds: ["structure", "structure"], roles: ["reference", "mobile"] },
  fsc: { kinds: ["volume", "volume"], roles: ["halfMap1", "halfMap2"] },
  geometry: { kinds: ["structure"], roles: ["structure"] },
  prediction: { kinds: ["structure"], roles: ["structure"] },
  trajectory: { kinds: ["structure"], roles: ["trajectory"] },
};

/** The object kinds that must be distinct for a metric (same-kind roles). */
export function metricNeedsDistinctLabels(metric: MeasureMetric): boolean {
  const kinds = MEASURE_REQUIREMENTS[metric].kinds;
  return kinds.length > 1 && new Set(kinds).size === 1;
}

/** The additional structural / volumetric analyses `bio_analyze` accepts. */
export const ANALYZE_METRICS = [
  "sasa",
  "volume",
  "pockets",
  "waters",
  "water-check",
  "daq",
] as const;
export type AnalyzeMetric = (typeof ANALYZE_METRICS)[number];

export const ANALYZE_REQUIREMENTS: Readonly<Record<AnalyzeMetric, MeasureRequirement>> = {
  sasa: { kinds: ["structure"], roles: ["structure"] },
  volume: { kinds: ["volume"], roles: ["volume"] },
  pockets: { kinds: ["structure"], roles: ["structure"] },
  waters: { kinds: ["structure", "volume"], roles: ["structure", "volume"] },
  "water-check": { kinds: ["structure"], roles: ["structure"] },
  daq: { kinds: ["structure", "volume"], roles: ["structure", "volume"] },
};

export const INTERACTION_SCOPES = ["ligand", "interface", "selection", "all"] as const;
export type InteractionScope = (typeof INTERACTION_SCOPES)[number];
export const INTERACTION_KINDS = [
  "hbond",
  "salt-bridge",
  "pi-stacking",
  "hydrophobic",
  "metal",
] as const;
export type InteractionKind = (typeof INTERACTION_KINDS)[number];

export const DOCKING_FORMATS = ["pdbqt", "sdf"] as const;
export type DockingFormat = (typeof DOCKING_FORMATS)[number];

export const MORPH_METHODS = ["corkscrew", "linear"] as const;
export type MorphMethod = (typeof MORPH_METHODS)[number];
export const MORPH_EASINGS = ["sine", "linear"] as const;
export type MorphEasing = (typeof MORPH_EASINGS)[number];
export const MORPH_FRAME_RANGE = { min: 2, max: 240 } as const;

/** Ask the studio for one metric. */
export interface MeasureCommand {
  readonly kind: "measure";
  /** Request id minted by the host; echoed on the result. */
  readonly id: string;
  readonly metric: MeasureMetric;
  /** Labels in the order {@link MEASURE_REQUIREMENTS} declares. */
  readonly labels: readonly string[];
}

/** Ask the studio to superpose one or more mobile structures onto a reference. */
export interface AlignCommand {
  readonly kind: "align";
  readonly id: string;
  readonly reference: string;
  readonly mobiles: readonly string[];
  /** Defaults to `us-align` on the host side. */
  readonly method?: AlignMethod;
}

/** Ask the studio for one additional analysis metric. */
export interface AnalyzeCommand {
  readonly kind: "analyze";
  readonly id: string;
  readonly metric: AnalyzeMetric;
  readonly labels: readonly string[];
}

/** Detect interactions on one structure, or receptor/ligand interactions on two. */
export interface InteractionsCommand {
  readonly kind: "interactions";
  readonly id: string;
  readonly target: string;
  /** When present, `target` is the receptor and this is the ligand structure. */
  readonly ligand?: string;
  readonly scope?: InteractionScope;
  readonly kinds?: readonly InteractionKind[];
  readonly maxInteractions?: number;
}

/** Fit a target object to a reference volume. */
export interface FitCommand {
  readonly kind: "fit";
  readonly id: string;
  readonly volume: string;
  readonly target: string;
  readonly applyBest?: boolean;
}

/** Morph between two loaded structures. */
export interface MorphCommand {
  readonly kind: "morph";
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly frames?: number;
  readonly method?: MorphMethod;
  readonly easing?: MorphEasing;
  readonly label?: string;
}

/** Load docking poses for an existing receptor structure. */
export interface DockingCommand {
  readonly kind: "docking";
  readonly id: string;
  readonly receptor: string;
  readonly ligand: string;
  readonly format?: DockingFormat;
  readonly label?: string;
  readonly showInteractions?: boolean;
}

/** Evaluate a crosslink-restraint file against an existing structure. */
export interface CrosslinksCommand {
  readonly kind: "crosslinks";
  readonly id: string;
  readonly structure: string;
  readonly path: string;
  readonly maxDistanceA?: number;
  readonly showMarkers?: boolean;
  readonly label?: string;
}

export type StudioCommand =
  | MeasureCommand
  | AlignCommand
  | AnalyzeCommand
  | InteractionsCommand
  | FitCommand
  | MorphCommand
  | DockingCommand
  | CrosslinksCommand;

/** A command before the host mints its request id. */
export type CommandDraft =
  | Omit<MeasureCommand, "id">
  | Omit<AlignCommand, "id">
  | Omit<AnalyzeCommand, "id">
  | Omit<InteractionsCommand, "id">
  | Omit<FitCommand, "id">
  | Omit<MorphCommand, "id">
  | Omit<DockingCommand, "id">
  | Omit<CrosslinksCommand, "id">;

/** Attach the host-minted id to a draft. */
export function withCommandId(draft: CommandDraft, id: string): StudioCommand {
  return { ...draft, id } as StudioCommand;
}

/**
 * Why a command could not be answered.
 *
 * The first five are the failure modes the tools must report deterministically;
 * the rest distinguish a cancelled call, an unloaded plugin, a full queue and a
 * half that is too old to know a method.
 */
export const COMMAND_ERROR_CODES = [
  "no-client",
  "timeout",
  "unknown-label",
  "wrong-kind",
  "ambiguous-label",
  "engine-error",
  "bad-request",
  "aborted",
  "busy",
  "unsupported",
] as const;
export type CommandErrorCode = (typeof COMMAND_ERROR_CODES)[number];

export interface CommandError {
  readonly code: CommandErrorCode;
  readonly message: string;
}

/** A lossless JSON value, so a payload can cross the wire unchanged. */
export type CommandJson =
  | string
  | number
  | boolean
  | null
  | CommandJson[]
  | { [key: string]: CommandJson };

/** The engine numbers, as a plain JSON object the model can read. */
export type CommandPayload = { readonly [key: string]: CommandJson };

/** A successful result: the request id plus the engine's payload. */
export interface CommandSuccess {
  readonly id: string;
  readonly ok: true;
  readonly payload: CommandPayload;
}

/** A failed result: the request id plus a machine-readable code and a sentence. */
export interface CommandFailure {
  readonly id: string;
  readonly ok: false;
  readonly error: CommandError;
}

export type CommandResult = CommandSuccess | CommandFailure;

/** The body of the result POST; the session fences results to their owner. */
export interface CommandSubmission {
  readonly sessionId: string;
  readonly result: CommandResult;
}

/** Build a successful envelope. */
export function commandSuccess(id: string, payload: CommandPayload): CommandSuccess {
  return { id, ok: true, payload };
}

/** Build a failed envelope. */
export function commandFailure(id: string, code: CommandErrorCode, message: string): CommandFailure {
  return { id, ok: false, error: { code, message } };
}

/** Whether a value is one of the declared metrics. */
export function isMeasureMetric(value: unknown): value is MeasureMetric {
  return typeof value === "string" && (MEASURE_METRICS as readonly string[]).includes(value);
}

/** Whether a value is one of the declared alignment methods. */
export function isAlignMethod(value: unknown): value is AlignMethod {
  return typeof value === "string" && (ALIGN_METHODS as readonly string[]).includes(value);
}

/** Whether a value is one of the additional analysis metrics. */
export function isAnalyzeMetric(value: unknown): value is AnalyzeMetric {
  return typeof value === "string" && (ANALYZE_METRICS as readonly string[]).includes(value);
}

function isOneOf<T extends string>(value: unknown, values: readonly T[]): value is T {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

function isOptionalBoolean(value: unknown): value is boolean | undefined {
  return value === undefined || typeof value === "boolean";
}

function isFiniteInRange(
  value: unknown,
  min: number,
  max: number,
  integer: boolean,
): value is number {
  return (
    typeof value === "number"
    && Number.isFinite(value)
    && value >= min
    && value <= max
    && (!integer || Number.isInteger(value))
  );
}

/** Whether a value is one of the declared error codes. */
export function isCommandErrorCode(value: unknown): value is CommandErrorCode {
  return typeof value === "string" && (COMMAND_ERROR_CODES as readonly string[]).includes(value);
}

/** Cap on labels per command. A measure metric needs at most two; eight mobiles
 *  is already far beyond anything a superposition call should ask for. */
export const MAX_COMMAND_LABELS = 8;

/**
 * Validate one lossless JSON value.
 *
 * The recursion is bounded because the body arrives from the browser (via the
 * fenced result route): a pathological payload must be rejected as bad input,
 * not overflow the stack. The node budget does the same for a wide object.
 */
function isCommandJson(value: unknown, depth = 0, budget = { nodes: 0 }): value is CommandJson {
  budget.nodes += 1;
  if (budget.nodes > 20_000 || depth > 12) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) {
    return value.every((item) => isCommandJson(item, depth + 1, budget));
  }
  if (typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!isCommandJson(record[key], depth + 1, budget)) return false;
  }
  return true;
}

/** Whether a value is a plain JSON object suitable for a result payload. */
export function isCommandPayload(value: unknown): value is CommandPayload {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return isCommandJson(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** Whether every label names a different object, ignoring case. */
export function labelsAreDistinct(labels: readonly string[]): boolean {
  return new Set(labels.map((label) => label.toLowerCase())).size === labels.length;
}

function isLabelList(value: unknown, min: number): value is readonly string[] {
  return (
    Array.isArray(value)
    && value.length >= min
    && value.length <= MAX_COMMAND_LABELS
    && value.every(isNonEmptyString)
  );
}

/**
 * Validate a command that arrived over the wire.
 *
 * @returns the command, or `undefined` when any field is missing or malformed.
 * A malformed command is a version skew between the two halves, so the caller
 * drops it rather than throwing its poll loop into a retry storm.
 */
export function parseCommand(value: unknown): StudioCommand | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as Record<string, unknown>;
  if (!isNonEmptyString(candidate["id"])) return undefined;
  if (candidate["kind"] === "measure") {
    if (!isMeasureMetric(candidate["metric"])) return undefined;
    const requirement = MEASURE_REQUIREMENTS[candidate["metric"]];
    // The count is fixed by the metric; accepting "at least one" would make the
    // client guess which label plays which role.
    if (!isLabelList(candidate["labels"], requirement.kinds.length)) return undefined;
    if ((candidate["labels"] as readonly string[]).length !== requirement.kinds.length) return undefined;
    if (
      metricNeedsDistinctLabels(candidate["metric"])
      && !labelsAreDistinct(candidate["labels"] as readonly string[])
    ) {
      return undefined;
    }
    return {
      kind: "measure",
      id: candidate["id"],
      metric: candidate["metric"],
      labels: [...(candidate["labels"] as readonly string[])],
    };
  }
  if (candidate["kind"] === "align") {
    const reference = candidate["reference"];
    if (!isNonEmptyString(reference)) return undefined;
    const method = candidate["method"];
    if (method !== undefined && !isAlignMethod(method)) return undefined;
    if (!isLabelList(candidate["mobiles"], 1)) return undefined;
    const mobiles = candidate["mobiles"];
    // Superposing a structure onto itself is never what the caller meant, and
    // the engine would report a meaningless zero RMSD for it.
    if (
      mobiles.some((label) => label.toLowerCase() === reference.toLowerCase())
      || !labelsAreDistinct(mobiles)
    ) {
      return undefined;
    }
    return {
      kind: "align",
      id: candidate["id"],
      reference,
      mobiles: [...mobiles],
      ...(method === undefined ? {} : { method }),
    };
  }
  if (candidate["kind"] === "analyze") {
    if (!isAnalyzeMetric(candidate["metric"])) return undefined;
    const requirement = ANALYZE_REQUIREMENTS[candidate["metric"]];
    if (!isLabelList(candidate["labels"], requirement.kinds.length)) return undefined;
    if ((candidate["labels"] as readonly string[]).length !== requirement.kinds.length) return undefined;
    return {
      kind: "analyze",
      id: candidate["id"],
      metric: candidate["metric"],
      labels: [...(candidate["labels"] as readonly string[])],
    };
  }
  if (candidate["kind"] === "interactions") {
    if (!isNonEmptyString(candidate["target"])) return undefined;
    const ligand = candidate["ligand"];
    if (ligand !== undefined && !isNonEmptyString(ligand)) return undefined;
    const scope = candidate["scope"];
    if (scope !== undefined && !isOneOf(scope, INTERACTION_SCOPES)) return undefined;
    const kinds = candidate["kinds"];
    if (
      kinds !== undefined
      && (
        !Array.isArray(kinds)
        || kinds.length === 0
        || kinds.length > INTERACTION_KINDS.length
        || !kinds.every((kind) => isOneOf(kind, INTERACTION_KINDS))
      )
    ) {
      return undefined;
    }
    const maxInteractions = candidate["maxInteractions"];
    if (maxInteractions !== undefined && !isFiniteInRange(maxInteractions, 1, 1000, true)) {
      return undefined;
    }
    if (
      ligand !== undefined
      && typeof candidate["target"] === "string"
      && ligand.toLowerCase() === candidate["target"].trim().toLowerCase()
    ) {
      return undefined;
    }
    return {
      kind: "interactions",
      id: candidate["id"],
      target: candidate["target"],
      ...(ligand === undefined ? {} : { ligand }),
      ...(scope === undefined ? {} : { scope }),
      ...(kinds === undefined ? {} : { kinds: [...(kinds as readonly InteractionKind[])] }),
      ...(maxInteractions === undefined ? {} : { maxInteractions }),
    };
  }
  if (candidate["kind"] === "fit") {
    if (!isNonEmptyString(candidate["volume"]) || !isNonEmptyString(candidate["target"])) return undefined;
    if (!isOptionalBoolean(candidate["applyBest"])) return undefined;
    const applyBest = candidate["applyBest"];
    return {
      kind: "fit",
      id: candidate["id"],
      volume: candidate["volume"],
      target: candidate["target"],
      ...(applyBest === undefined ? {} : { applyBest }),
    };
  }
  if (candidate["kind"] === "morph") {
    if (!isNonEmptyString(candidate["from"]) || !isNonEmptyString(candidate["to"])) return undefined;
    if (
      typeof candidate["from"] === "string"
      && typeof candidate["to"] === "string"
      && candidate["from"].trim().toLowerCase() === candidate["to"].trim().toLowerCase()
    ) {
      return undefined;
    }
    const frames = candidate["frames"];
    if (
      frames !== undefined
      && !isFiniteInRange(frames, MORPH_FRAME_RANGE.min, MORPH_FRAME_RANGE.max, true)
    ) {
      return undefined;
    }
    const method = candidate["method"];
    if (method !== undefined && !isOneOf(method, MORPH_METHODS)) return undefined;
    const easing = candidate["easing"];
    if (easing !== undefined && !isOneOf(easing, MORPH_EASINGS)) return undefined;
    const label = candidate["label"];
    if (label !== undefined && typeof label !== "string") return undefined;
    return {
      kind: "morph",
      id: candidate["id"],
      from: candidate["from"],
      to: candidate["to"],
      ...(frames === undefined ? {} : { frames }),
      ...(method === undefined ? {} : { method }),
      ...(easing === undefined ? {} : { easing }),
      ...(label === undefined ? {} : { label }),
    };
  }
  if (candidate["kind"] === "docking") {
    if (!isNonEmptyString(candidate["receptor"]) || !isNonEmptyString(candidate["ligand"])) return undefined;
    const format = candidate["format"];
    if (format !== undefined && !isOneOf(format, DOCKING_FORMATS)) return undefined;
    const label = candidate["label"];
    if (label !== undefined && typeof label !== "string") return undefined;
    if (!isOptionalBoolean(candidate["showInteractions"])) return undefined;
    const showInteractions = candidate["showInteractions"];
    return {
      kind: "docking",
      id: candidate["id"],
      receptor: candidate["receptor"],
      ligand: candidate["ligand"],
      ...(format === undefined ? {} : { format }),
      ...(label === undefined ? {} : { label }),
      ...(showInteractions === undefined ? {} : { showInteractions }),
    };
  }
  if (candidate["kind"] === "crosslinks") {
    if (!isNonEmptyString(candidate["structure"]) || !isNonEmptyString(candidate["path"])) return undefined;
    const maxDistanceA = candidate["maxDistanceA"];
    if (maxDistanceA !== undefined && !isFiniteInRange(maxDistanceA, 0.1, 1000, false)) return undefined;
    const label = candidate["label"];
    if (label !== undefined && typeof label !== "string") return undefined;
    if (!isOptionalBoolean(candidate["showMarkers"])) return undefined;
    const showMarkers = candidate["showMarkers"];
    return {
      kind: "crosslinks",
      id: candidate["id"],
      structure: candidate["structure"],
      path: candidate["path"],
      ...(maxDistanceA === undefined ? {} : { maxDistanceA }),
      ...(label === undefined ? {} : { label }),
      ...(showMarkers === undefined ? {} : { showMarkers }),
    };
  }
  return undefined;
}

/**
 * Validate a result envelope.
 *
 * @returns the result, or `undefined` when the shape is not ours. An invalid
 * result is not delivered to the waiting tool; the caller answers
 * `accepted: false` and the tool times out with a deterministic error.
 */
export function parseCommandResult(value: unknown): CommandResult | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as Record<string, unknown>;
  if (!isNonEmptyString(candidate["id"])) return undefined;
  if (candidate["ok"] === true) {
    if (!isCommandPayload(candidate["payload"])) return undefined;
    return { id: candidate["id"], ok: true, payload: candidate["payload"] };
  }
  if (candidate["ok"] === false) {
    const error = candidate["error"];
    if (typeof error !== "object" || error === null) return undefined;
    const fields = error as Record<string, unknown>;
    if (!isCommandErrorCode(fields["code"]) || !isNonEmptyString(fields["message"])) return undefined;
    return { id: candidate["id"], ok: false, error: { code: fields["code"], message: fields["message"] } };
  }
  return undefined;
}

/**
 * Validate the body of `POST /bioviewer/result`.
 *
 * The session id is validated alongside the result because a result is only
 * meaningful for the session whose command it answers; the route uses it to
 * refuse a cross-session post instead of resolving someone else's tool call.
 */
export function parseCommandSubmission(value: unknown): CommandSubmission | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as Record<string, unknown>;
  if (!isNonEmptyString(candidate["sessionId"])) return undefined;
  const result = parseCommandResult(candidate["result"]);
  if (result === undefined) return undefined;
  return { sessionId: candidate["sessionId"], result };
}
