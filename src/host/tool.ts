/**
 * The model-facing bio tools: `bio_open`, `bio_add`, `bio_sequence` and the
 * eight analysis round trips (`bio_measure` through `bio_crosslinks`).
 *
 * This is the host half of agent-triggered viewing and analysis: the model
 * calls a tool, the host queues a request for the CALLING session's sidebar,
 * and the sidebar long-polls it back (`./route.ts` + `./registry.ts`).
 *
 * `bio_open` always makes a new tab. `bio_add` stacks into the live BioViewer
 * (a density map over a structure, markers over a map, a second PDB). Both
 * share the same queue and the same target grammar; the client decides whether
 * an add has a studio to land in.
 *
 * The analysis tools use the round trip instead (`./commands.ts`): the tool
 * parks a command and awaits the client's bounded JSON, bounded by
 * `COMMAND_WAIT_MS`. Some tools also create objects (morph, docking,
 * crosslink markers), but only against the live studio — they never open a
 * workspace tab.
 *
 * They deliberately coexist with better-sidebar's own `sidebar_open` and are
 * not a replacement for it: `sidebar_open` opens anything the editor can
 * render, while these are bio-aware — they validate the extension against our
 * format table, accept `pdb:` / `alphafold:` / `emdb:` / `xray:` accessions that have no
 * local path at all, and refuse an unsupported file with the list of supported
 * formats instead of opening it as text. The descriptions say so, because the
 * model picks between the tools from the description alone.
 *
 * The shape follows better-sidebar's `registerOpenTool`
 * (`node_modules/dsh-better-sidebar/src/agent-opens.ts:209-276`): the session
 * comes from `exec.agent` (the model never passes a sessionId), the canonical
 * value is one lossless JSON object, and the model-facing text is a separate
 * pure projection.
 *
 * @module dsh-bioviewer/host/tool
 */
import type { Context } from "@deepseek-ai/cordis";
import type { ContentBlock } from "@deepseek-ai/dsh-llm";
import type { Session } from "@deepseek-ai/dsh-session";
import { defineTool } from "@deepseek-ai/dsh-tools";
import type { ToolRunContext } from "@deepseek-ai/dsh-tools";
import { isAbsolute, resolve } from "node:path";
// Type-only: brings in the `ctx.workingDirectory` augmentation. The service is
// a host package (present in any deployment that can run this plugin), and the
// import is erased at build time — the plugin never value-imports it.
import type {} from "@deepseek-ai/dsh-working-directory";
import {
  ALIGN_METHODS,
  ANALYZE_METRICS,
  ANALYZE_REQUIREMENTS,
  DOCKING_FORMATS,
  INTERACTION_KINDS,
  INTERACTION_SCOPES,
  labelsAreDistinct,
  MEASURE_METRICS,
  MEASURE_REQUIREMENTS,
  metricNeedsDistinctLabels,
  MAX_COMMAND_LABELS,
  MORPH_EASINGS,
  MORPH_FRAME_RANGE,
  MORPH_METHODS,
  TRAJECTORY_ANALYSIS_MAX_FRAMES,
  TRAJECTORY_ANALYSIS_MAX_PROFILE_POINTS,
  type AlignMethod,
  type AnalyzeMetric,
  type CommandJson,
  type CommandResult,
  type DockingFormat,
  type InteractionKind,
  type InteractionScope,
  type MeasureMetric,
  type MorphEasing,
  type MorphMethod,
} from "../shared/commands";
import { detectBioFile } from "../shared/formats";
import {
  MAX_SEQUENCE_FILES,
  supportedExtensionsText,
  type OpenMode,
  type SequenceSort,
} from "../shared/opens";
import { COMMAND_WAIT_MS, type CommandRegistry } from "./commands";
import type { OpenRegistry } from "./registry";
import { resolveOpen, resolveSequence } from "./target";

/** The tool name the model sees for a new tab. */
export const BIO_OPEN_TOOL = "bio_open";
/** The tool name the model sees for stacking into the live viewer. */
export const BIO_ADD_TOOL = "bio_add";
/** The tool name the model sees for measuring the live viewer. */
export const BIO_MEASURE_TOOL = "bio_measure";
/** The tool name the model sees for superposing structures in the live viewer. */
export const BIO_ALIGN_TOOL = "bio_align";
/** The tool name the model sees for loading several structural frames as one sequence. */
export const BIO_SEQUENCE_TOOL = "bio_sequence";
export const BIO_ANALYZE_TOOL = "bio_analyze";
export const BIO_INTERACTIONS_TOOL = "bio_interactions";
export const BIO_FIT_TOOL = "bio_fit";
export const BIO_MORPH_TOOL = "bio_morph";
export const BIO_DOCKING_TOOL = "bio_docking";
export const BIO_CROSSLINKS_TOOL = "bio_crosslinks";

/** The tool's parameters (mirrors `parameters` below). */
interface BioOpenArgs {
  readonly target: string;
  readonly title?: string;
}

/** The canonical value both tools return (mirrors `output.schema` below). */
interface BioOpenResult {
  readonly kind: "file" | "structure" | "sequence";
  readonly target: string;
  readonly title: string;
  readonly delivered: boolean;
}

const SUPPORTED =
  `Supported extensions: ${supportedExtensionsText()} (each is also accepted with a .gz suffix). `;

const TARGET_DESCRIPTION =
  "a file path (absolute or relative to the session working directory), or a database entry as `pdb:1cbs`, `alphafold:P00533`, `emdb:EMD-1234`, `xray:1cbs`, `pubchem:aspirin`, `ccd:ATP`, `smiles:CCO` or `esmatlas:MGYP001480526517`";

/** Extract the calling agent or throw the canonical "no agent" error. */
function requireAgent(agent: ToolRunContext["agent"], tool: string): NonNullable<ToolRunContext["agent"]> {
  if (agent === undefined) {
    throw new Error(`${tool} requires an initiating agent`);
  }
  return agent;
}

/**
 * The calling session's working directory.
 *
 * The committed directory is the authority for a live session — it tracks `cd`
 * — and the immutable session header keeps the directory the session was
 * created in, which is the only fallback available. Same rule, and same
 * precedence, as better-sidebar's `sessionCwdOf`
 * (`node_modules/dsh-better-sidebar/src/index.ts:213-220`); the tool only ever
 * runs for a live session, so the stored-header path that helper needs for a
 * detached session does not apply here.
 */
function sessionCwdOf(ctx: Context, session: Session): string | undefined {
  const committed = ctx.get("workingDirectory")?.get(session);
  if (committed !== undefined && committed !== "") return committed;
  const header = session.header.cwd;
  return header !== undefined && header !== "" ? header : undefined;
}

/** Pure text projection helper (the canonical value is already structured). */
function textRender<T>(fn: (value: T) => string): (_args: unknown, value: unknown) => ContentBlock[] {
  return (_args, value) => [{ type: "text", text: fn(value as T) }];
}

const OUTPUT_SCHEMA = {
  type: "object" as const,
  additionalProperties: false as const,
  properties: {
    kind: {
      type: "string" as const,
      required: true as const,
      description: "What was opened: file | structure | sequence.",
    },
    target: {
      type: "string" as const,
      required: true as const,
      description: "The absolute path, or the normalised source:id of the database entry.",
    },
    title: { type: "string" as const, required: true as const, description: "The tab or object title used." },
    delivered: {
      type: "boolean" as const,
      required: true as const,
      description:
        "Whether the request reached a connected sidebar at call time (false = queued until that session's sidebar is next shown).",
    },
  },
};

const PARAMETERS = {
  target: {
    type: "string" as const,
    required: true as const,
    description: TARGET_DESCRIPTION,
  },
  title: {
    type: "string" as const,
    description:
      "Optional title (defaults to the file name, or the database and id for a structure entry).",
  },
};

function executeViewerTool(
  ctx: Context,
  registry: OpenRegistry,
  mode: OpenMode,
  tool: string,
): (args: BioOpenArgs, exec: ToolRunContext) => Promise<BioOpenResult> {
  return async (args, exec) => {
    // Cancellation is checked before the work and again before the handover:
    // an aborted call must not leave a request queued for a turn that is gone.
    exec.signal.throwIfAborted();
    const session = requireAgent(exec.agent, tool).session;
    const resolved = resolveOpen(args.target, args.title, sessionCwdOf(ctx, session), mode);
    exec.signal.throwIfAborted();
    const { delivered } = registry.enqueue(session.id, resolved.request);
    return { kind: resolved.kind, target: resolved.target, title: resolved.title, delivered };
  };
}

/** `bio_sequence`'s parameters. */
interface BioSequenceArgs {
  readonly paths: readonly string[];
  readonly label?: string;
  readonly sort?: SequenceSort;
  readonly mode?: OpenMode;
}

const SEQUENCE_PARAMETERS = {
  paths: {
    type: "array" as const,
    required: true as const,
    items: { type: "string" as const },
    description:
      `Ordered structure/molecule file paths (absolute or relative to the session working directory), 1–${MAX_SEQUENCE_FILES} files. `
      + "Formats such as PDB, mmCIF, PQR and lammps_data are accepted; volumes and trajectories are not.",
  },
  label: {
    type: "string" as const,
    description: "Optional sequence label (defaults to the first file's base name plus \" sequence\").",
  },
  sort: {
    type: "string" as const,
    enum: ["natural", "none"] as const,
    description: "Frame ordering: natural (default, numeric-aware filename order) or none (keep the supplied order).",
  },
  mode: {
    type: "string" as const,
    enum: ["open", "add"] as const,
    description:
      "open (default) adds a new BioViewer tab; add stacks the sequence into the active BioViewer.",
  },
};

const SEQUENCE_OUTPUT_SCHEMA = {
  type: "object" as const,
  additionalProperties: false as const,
  properties: {
    kind: {
      type: "string" as const,
      required: true as const,
      enum: ["sequence"] as const,
      description: "Always sequence.",
    },
    paths: {
      type: "json" as const,
      required: true as const,
      description: "Absolute paths of the frames, in the order supplied.",
    },
    title: { type: "string" as const, required: true as const, description: "The sequence label used." },
    delivered: {
      type: "boolean" as const,
      required: true as const,
      description: "Whether the request reached a connected sidebar at call time.",
    },
  },
};

function executeSequenceTool(
  ctx: Context,
  registry: OpenRegistry,
): (args: BioSequenceArgs, exec: ToolRunContext) => Promise<{
  kind: "sequence";
  paths: string[];
  title: string;
  delivered: boolean;
}> {
  return async (args, exec) => {
    exec.signal.throwIfAborted();
    const session = requireAgent(exec.agent, BIO_SEQUENCE_TOOL).session;
    const resolved = resolveSequence(
      args.paths,
      args.label,
      sessionCwdOf(ctx, session),
      args.mode ?? "open",
      args.sort,
    );
    exec.signal.throwIfAborted();
    const { delivered } = registry.enqueue(session.id, resolved.request);
    return { kind: "sequence", paths: [...resolved.paths], title: resolved.title, delivered };
  };
}

/**
 * Register `bio_open` and `bio_add` against the host tool registry.
 *
 * A host without a tool registry (a stripped-down composition) is logged and
 * skipped rather than thrown at: this plugin's main job is the sidebar UI, and
 * losing the agent-triggered tools must not take the whole plugin down.
 *
 * @param ctx - host plugin context (carries `tools` and `workingDirectory`).
 * @param registry - the open-request registry the tools queue into.
 * @returns a disposer that unregisters both tools.
 */
export function registerViewerTools(ctx: Context, registry: OpenRegistry): () => void {
  const tools = ctx.get("tools");
  if (tools === undefined) {
    ctx.logger.warn(
      `[dsh-bioviewer] no tool registry on this host; the ${BIO_OPEN_TOOL} and ${BIO_ADD_TOOL} tools are not registered`,
    );
    return () => {};
  }

  const disposeOpen = tools.register(defineTool({
    name: BIO_OPEN_TOOL,
    description:
      "Open a biomolecular file or a database structure in a new BioViewer tab. "
      + "Use this instead of sidebar_open for structures and molecules: the extension is validated against the supported biomolecular formats "
      + "(an unsupported file is refused with an actionable error rather than opened in the text editor), and a database entry is addressed directly "
      + "as `pdb:1cbs`, `alphafold:P00533`, `emdb:EMD-1234`, `xray:1cbs`, `pubchem:aspirin`, `ccd:ATP`, `smiles:CCO` or `esmatlas:MGYP001480526517` with no local file involved. "
      + "Use bio_add to stack another object into a viewer that is already open (overlay a map, add markers, load a second structure). "
      + SUPPORTED
      + "The path may be absolute or relative to the session working directory. "
      + "The open lands in the CALLING session's sidebar: while that session's sidebar view is not connected, "
      + "the open is queued and delivered when the session sidebar is next shown — the result reports `delivered` so you know whether it is visible right now.",
    parameters: PARAMETERS,
    output: {
      schema: OUTPUT_SCHEMA,
      render: textRender((v: BioOpenResult) =>
        v.delivered
          ? `Opened ${v.kind} "${v.title}" (${v.target}) in the BioViewer sidebar.`
          : `Requested opening ${v.kind} "${v.title}" (${v.target}) in the BioViewer sidebar — the session sidebar is not connected yet, so the open is queued and will appear when it is next shown.`,
      ),
    },
    execute: executeViewerTool(ctx, registry, "open", BIO_OPEN_TOOL),
  }));

  const disposeAdd = tools.register(defineTool({
    name: BIO_ADD_TOOL,
    description:
      "Add a biomolecular file or a database entry to the BioViewer already on screen, stacking it as another Mol* object in the same canvas. "
      + "Use this to overlay a density map on a structure, draw Chimera markers over a map, or load a second PDB next to the first. "
      + "If no BioViewer is open in this session, one is created first (same as bio_open). "
      + "Use bio_open instead when you want a separate tab. "
      + "A database entry is addressed as `pdb:1cbs`, `alphafold:P00533`, `emdb:EMD-1234`, `xray:1cbs`, `pubchem:aspirin`, `ccd:ATP`, `smiles:CCO` or `esmatlas:MGYP001480526517`. "
      + SUPPORTED
      + "The path may be absolute or relative to the session working directory. "
      + "The add lands in the CALLING session's sidebar: while that session's sidebar view is not connected, "
      + "the add is queued and delivered when the session sidebar is next shown — the result reports `delivered` so you know whether it reached a client right now.",
    parameters: PARAMETERS,
    output: {
      schema: OUTPUT_SCHEMA,
      render: textRender((v: BioOpenResult) =>
        v.delivered
          ? `Added ${v.kind} "${v.title}" (${v.target}) to the BioViewer.`
          : `Requested adding ${v.kind} "${v.title}" (${v.target}) to the BioViewer — the session sidebar is not connected yet, so the add is queued and will appear when it is next shown.`,
      ),
    },
    execute: executeViewerTool(ctx, registry, "add", BIO_ADD_TOOL),
  }));

  const disposeSequence = tools.register(defineTool({
    name: BIO_SEQUENCE_TOOL,
    description:
      "Load several aligned parallel structures as consecutive frames of one sequence object "
      + "(MolStudio's loadStructureSequence). Frames keep the supplied order, or are sorted naturally by file name. "
      + "Creates a new BioViewer tab by default; pass mode=add to stack into the active BioViewer. "
      + "This returns immediately after queueing, like bio_open / bio_add; it does not wait for the frames to render.",
    parameters: SEQUENCE_PARAMETERS,
    output: {
      schema: SEQUENCE_OUTPUT_SCHEMA,
      render: textRender((v: { paths: string[]; title: string; delivered: boolean }) =>
        `${v.delivered ? "Loaded" : "Queued"} ${v.paths.length} frame(s) as sequence "${v.title}" in the BioViewer sidebar.`,
      ),
    },
    execute: executeSequenceTool(ctx, registry),
  }));

  return () => {
    disposeSequence();
    disposeAdd();
    disposeOpen();
  };
}

// ── analysis tools ─────────────────────────────────────────────────────────

/** `bio_measure`'s parameters (mirrors `MEASURE_PARAMETERS` below). */
interface BioMeasureArgs {
  readonly metric: MeasureMetric;
  readonly labels: readonly string[];
}

/** `bio_align`'s parameters (mirrors `ALIGN_PARAMETERS` below). */
interface BioAlignArgs {
  readonly reference: string;
  readonly mobiles: readonly string[];
  readonly method?: AlignMethod;
}

/** The canonical `bio_measure` value (mirrors `MEASURE_OUTPUT_SCHEMA`). */
interface BioMeasureResult {
  readonly metric: MeasureMetric;
  readonly objects: CommandJson;
  readonly values: CommandJson;
}

/** The canonical `bio_align` value (mirrors `ALIGN_OUTPUT_SCHEMA`). */
interface BioAlignResult {
  readonly method: AlignMethod;
  readonly reference: string;
  readonly mobiles: string[];
  readonly results: CommandJson;
}

const METRIC_HELP: Readonly<Record<MeasureMetric, string>> = {
  qscore: "structure + volume",
  cc: "structure + volume",
  dockq: "reference structure + mobile structure (a complex, so DockQ can find interfaces)",
  fsc: "half-map volume + half-map volume",
  geometry: "structure",
  prediction: "structure (pLDDT / PAE / pTM, from a prediction model)",
  trajectory: "MD trajectory structure (RMSD, radius of gyration, per-residue RMSF)",
};

const LABEL_ORDER_HELP =
  "Label order: qscore/cc = [structure, volume]; dockq = [reference structure, mobile structure]; "
  + "fsc = [half-map 1, half-map 2]; geometry/prediction/trajectory = [structure]. ";

const MEASURE_PARAMETERS = {
  metric: {
    type: "string" as const,
    required: true as const,
    enum: MEASURE_METRICS,
    description:
      `Which metric to evaluate. ${MEASURE_METRICS.map((metric) => `${metric} = ${METRIC_HELP[metric]}`).join("; ")}.`,
  },
  labels: {
    type: "array" as const,
    required: true as const,
    items: { type: "string" as const },
    description:
      "Object labels already loaded in this session's BioViewer, in the metric's role order. "
      + "Use the titles bio_open / bio_add reported (for example \"1abc.pdb\", \"PDB 1CBS\", \"map.mrc\"); "
      + "the database loader's own label (\"1CBS\", \"EMD-1234\") is also matched. "
      + LABEL_ORDER_HELP,
  },
};

const ALIGN_PARAMETERS = {
  reference: {
    type: "string" as const,
    required: true as const,
    description: "Label of the reference structure that stays fixed (see bio_measure for the label rule).",
  },
  mobiles: {
    type: "array" as const,
    required: true as const,
    items: { type: "string" as const },
    description: `One or more mobile structure labels to superpose onto the reference (1–${MAX_COMMAND_LABELS}).`,
  },
  method: {
    type: "string" as const,
    enum: ALIGN_METHODS,
    description:
      "Superposition method: us-align (default, the US-align engine), tm-align, or sequence (sequence-only alignment).",
  },
};

const MEASURE_OUTPUT_SCHEMA = {
  type: "object" as const,
  additionalProperties: false as const,
  properties: {
    metric: {
      type: "string" as const,
      required: true as const,
      enum: MEASURE_METRICS,
      description: "The metric that was evaluated.",
    },
    objects: {
      type: "json" as const,
      required: true as const,
      description:
        "The resolved objects: [{ role, requested, label, kind, id }]. Ids are the client's; labels are what to use in later calls.",
    },
    values: {
      type: "json" as const,
      required: true as const,
      description: "The engine's numbers for this metric, as a plain JSON object keyed by what they measure.",
    },
  },
};

const ALIGN_OUTPUT_SCHEMA = {
  type: "object" as const,
  additionalProperties: false as const,
  properties: {
    method: {
      type: "string" as const,
      required: true as const,
      enum: ALIGN_METHODS,
      description: "The superposition method that ran.",
    },
    reference: {
      type: "string" as const,
      required: true as const,
      description: "The reference label exactly as passed in.",
    },
    mobiles: {
      type: "array" as const,
      required: true as const,
      items: { type: "string" as const },
      description: "The mobile labels exactly as passed in.",
    },
    results: {
      type: "json" as const,
      required: true as const,
      description:
        "One entry per mobile: { mobile, label, id, rmsd, alignedResidues, tmScore, seqIdentity, method, modeUsed, mirrored, atomCount }.",
    },
  },
};

/** Validate the measure arity/role rules the host can know before queueing. */
function validateMeasureArguments(metric: MeasureMetric, labels: readonly string[]): void {
  const requirement = MEASURE_REQUIREMENTS[metric];
  if (labels.length !== requirement.kinds.length || labels.some((label) => label === "")) {
    throw new Error(
      `${BIO_MEASURE_TOOL}: metric "${metric}" needs exactly ${requirement.kinds.length} non-empty label(s) `
        + `in the order ${requirement.roles.join(", ")}; got ${labels.length}.`,
    );
  }
  if (metricNeedsDistinctLabels(metric) && !labelsAreDistinct(labels)) {
    throw new Error(
      `${BIO_MEASURE_TOOL}: metric "${metric}" compares two ${requirement.kinds[0]} objects, `
        + "so the two labels must name different objects.",
    );
  }
}

/** Validate the align shape before queueing. */
function validateAlignArguments(reference: string, mobiles: readonly string[]): void {
  if (reference === "") throw new Error(`${BIO_ALIGN_TOOL}: the reference label is empty.`);
  if (mobiles.length === 0) {
    throw new Error(`${BIO_ALIGN_TOOL}: at least one mobile structure label is required.`);
  }
  if (mobiles.length > MAX_COMMAND_LABELS) {
    throw new Error(`${BIO_ALIGN_TOOL}: at most ${MAX_COMMAND_LABELS} mobile structures per call.`);
  }
  if (mobiles.some((label) => label === "")) {
    throw new Error(`${BIO_ALIGN_TOOL}: a mobile label is empty.`);
  }
  if (!labelsAreDistinct(mobiles)) {
    throw new Error(`${BIO_ALIGN_TOOL}: the mobile labels must be distinct.`);
  }
  if (mobiles.some((label) => label.toLowerCase() === reference.toLowerCase())) {
    throw new Error(`${BIO_ALIGN_TOOL}: the reference cannot also be a mobile structure.`);
  }
}

/** The one readable failure text both analysis tools use. */
function analysisFailureText(tool: string, subject: string, result: Extract<CommandResult, { ok: false }>): string {
  return `${tool} (${subject}) failed [${result.error.code}]: ${result.error.message}`;
}

/** Read one field of a successful payload or explain the version skew. */
function payloadField(
  tool: string,
  subject: string,
  result: Extract<CommandResult, { ok: true }>,
  field: string,
): CommandJson {
  const value = result.payload[field];
  if (value === undefined) {
    throw new Error(
      `${tool} (${subject}) failed [bad-request]: the BioViewer returned a result without "${field}" `
        + "(version skew between the plugin halves).",
    );
  }
  return value;
}

function executeMeasureTool(
  registry: CommandRegistry,
): (args: BioMeasureArgs, exec: ToolRunContext) => Promise<BioMeasureResult> {
  return async (args, exec) => {
    exec.signal.throwIfAborted();
    const session = requireAgent(exec.agent, BIO_MEASURE_TOOL).session;
    const labels = args.labels.map((label) => label.trim());
    validateMeasureArguments(args.metric, labels);
    exec.signal.throwIfAborted();
    const result = await registry.request(
      session.id,
      { kind: "measure", metric: args.metric, labels },
      { signal: exec.signal, timeoutMs: COMMAND_WAIT_MS },
    );
    if (!result.ok) throw new Error(analysisFailureText(BIO_MEASURE_TOOL, args.metric, result));
    exec.signal.throwIfAborted();
    return {
      metric: args.metric,
      objects: payloadField(BIO_MEASURE_TOOL, args.metric, result, "objects"),
      values: payloadField(BIO_MEASURE_TOOL, args.metric, result, "values"),
    };
  };
}

function executeAlignTool(
  registry: CommandRegistry,
): (args: BioAlignArgs, exec: ToolRunContext) => Promise<BioAlignResult> {
  return async (args, exec) => {
    exec.signal.throwIfAborted();
    const session = requireAgent(exec.agent, BIO_ALIGN_TOOL).session;
    const reference = args.reference.trim();
    const mobiles = args.mobiles.map((label) => label.trim());
    validateAlignArguments(reference, mobiles);
    const method = args.method ?? "us-align";
    exec.signal.throwIfAborted();
    const result = await registry.request(
      session.id,
      { kind: "align", reference, mobiles, method },
      { signal: exec.signal, timeoutMs: COMMAND_WAIT_MS },
    );
    if (!result.ok) throw new Error(analysisFailureText(BIO_ALIGN_TOOL, reference, result));
    exec.signal.throwIfAborted();
    return {
      method,
      reference,
      mobiles,
      results: payloadField(BIO_ALIGN_TOOL, reference, result, "results"),
    };
  };
}

// ── extended analysis and load tools ───────────────────────────────────────

interface BioAnalyzeArgs {
  readonly metric: AnalyzeMetric;
  readonly labels: readonly string[];
}

interface BioInteractionsArgs {
  readonly target: string;
  readonly ligand?: string;
  readonly scope?: InteractionScope;
  readonly kinds?: readonly InteractionKind[];
  readonly maxInteractions?: number;
}

interface BioFitArgs {
  readonly volume: string;
  readonly target: string;
  readonly applyBest?: boolean;
}

interface BioMorphArgs {
  readonly from: string;
  readonly to: string;
  readonly frames?: number;
  readonly method?: MorphMethod;
  readonly easing?: MorphEasing;
  readonly label?: string;
}

interface BioDockingArgs {
  readonly receptor: string;
  readonly ligand: string;
  readonly format?: DockingFormat;
  readonly label?: string;
  readonly showInteractions?: boolean;
}

interface BioCrosslinksArgs {
  readonly structure: string;
  readonly path: string;
  readonly maxDistanceA?: number;
  readonly showMarkers?: boolean;
  readonly label?: string;
}

const ANALYZE_HELP: Readonly<Record<AnalyzeMetric, string>> = {
  sasa: "solvent-accessible surface area of a structure (total, polar, apolar, groups, interfaces)",
  volume: "volume, surface area, integrated density and estimated molecular weight of a volume",
  pockets: "cavity/pocket detection on a structure (volume, druggability, lining residues)",
  waters: "find ordered-water peaks in a volume around a structure",
  "water-check": "check waters for high B-factors, clashes, orphan geometry and weak density",
  daq: "DNA/RNA/atom quality (DAQ) local validation metrics for structure + volume",
};

const ANALYZE_PARAMETERS = {
  metric: {
    type: "string" as const,
    required: true as const,
    enum: ANALYZE_METRICS,
    description:
      `Which analysis to run. ${ANALYZE_METRICS.map((metric) => `${metric} = ${ANALYZE_HELP[metric]}`).join("; ")}.`,
  },
  labels: {
    type: "array" as const,
    required: true as const,
    items: { type: "string" as const },
    description:
      "Loaded object labels in role order: sasa/pockets/water-check = [structure]; volume = [volume]; "
      + "waters/daq = [structure, volume]. Use the labels bio_open / bio_add reported.",
  },
};

const ANALYZE_OUTPUT_SCHEMA = {
  type: "object" as const,
  additionalProperties: false as const,
  properties: {
    metric: {
      type: "string" as const,
      required: true as const,
      enum: ANALYZE_METRICS,
      description: "The analysis metric that was evaluated.",
    },
    objects: {
      type: "json" as const,
      required: true as const,
      description: "Resolved objects in role order: [{ role, requested, label, kind, id }].",
    },
    values: {
      type: "json" as const,
      required: true as const,
      description: "Bounded analysis JSON; large per-residue/lining arrays are capped with *Truncated flags.",
    },
  },
};

const INTERACTIONS_PARAMETERS = {
  target: {
    type: "string" as const,
    required: true as const,
    description:
      "Structure label. With ligand set this is the receptor; without it, interactions are detected within/by this structure.",
  },
  ligand: {
    type: "string" as const,
    description:
      "Optional ligand structure label. When set, receptor/ligand docking interactions are detected between target and ligand.",
  },
  scope: {
    type: "string" as const,
    enum: INTERACTION_SCOPES,
    description: "Interaction scope (ligand, interface, selection or all).",
  },
  kinds: {
    type: "array" as const,
    items: { type: "string" as const, enum: INTERACTION_KINDS },
    description: "Optional subset of interaction kinds to report.",
  },
  maxInteractions: {
    type: "number" as const,
    description: "Optional engine cap on detected interactions (1–1000).",
  },
};

const INTERACTIONS_OUTPUT_SCHEMA = {
  type: "object" as const,
  additionalProperties: false as const,
  properties: {
    objects: {
      type: "json" as const,
      required: true as const,
      description: "Resolved receptor (and ligand, when supplied) objects.",
    },
    interactions: {
      type: "json" as const,
      required: true as const,
      description:
        "Bounded interaction state: counts by kind, enabled kinds, and up to 200 contacts with chain/residue/atom endpoints and distances.",
    },
  },
};

const FIT_PARAMETERS = {
  volume: {
    type: "string" as const,
    required: true as const,
    description: "Label of the reference density map (volume) to fit into.",
  },
  target: {
    type: "string" as const,
    required: true as const,
    description: "Label of the structure or volume to fit into the reference map.",
  },
  applyBest: {
    type: "boolean" as const,
    description: "Apply the best pose to the live target (default true); false reports poses without moving it.",
  },
};

const FIT_OUTPUT_SCHEMA = {
  type: "object" as const,
  additionalProperties: false as const,
  properties: {
    objects: { type: "json" as const, required: true as const, description: "Resolved volume and target objects." },
    applyBest: {
      type: "boolean" as const,
      required: true as const,
      description: "Whether the best pose was applied to the target.",
    },
    result: {
      type: "json" as const,
      required: true as const,
      description: "Backend metadata and up to 10 fit poses (rank, euler, translation, matrix, score, zScore, cc, pcc, overlap).",
    },
  },
};

const MORPH_PARAMETERS = {
  from: { type: "string" as const, required: true as const, description: "Label of the starting structure." },
  to: { type: "string" as const, required: true as const, description: "Label of the target structure." },
  frames: {
    type: "number" as const,
    description: `Number of morph frames (${MORPH_FRAME_RANGE.min}–${MORPH_FRAME_RANGE.max}, default 30).`,
  },
  method: {
    type: "string" as const,
    enum: MORPH_METHODS,
    description: "Morph method: corkscrew (default) or linear.",
  },
  easing: {
    type: "string" as const,
    enum: MORPH_EASINGS,
    description: "Morph easing: sine (default) or linear.",
  },
  label: { type: "string" as const, description: "Optional label for the generated morph object." },
};

const MORPH_OUTPUT_SCHEMA = {
  type: "object" as const,
  additionalProperties: false as const,
  properties: {
    objects: { type: "json" as const, required: true as const, description: "Resolved from/to structures." },
    result: {
      type: "json" as const,
      required: true as const,
      description:
        "Generated morph object metadata: objectId, label, frameCount, matchedAtoms, matchedResidues, pairRmsds (up to 64), method, backend, elapsedMs.",
    },
  },
};

const DOCKING_PARAMETERS = {
  receptor: {
    type: "string" as const,
    required: true as const,
    description: "Label of the loaded receptor structure.",
  },
  ligand: {
    type: "string" as const,
    required: true as const,
    description: "Path to the docking pose file (PDBQT or multi-pose SDF), absolute or relative to the session cwd.",
  },
  format: {
    type: "string" as const,
    enum: DOCKING_FORMATS,
    description: "Optional docking format override; normally inferred from .pdbqt or .sdf.",
  },
  label: { type: "string" as const, description: "Optional label for the loaded ligand/docking object." },
  showInteractions: {
    type: "boolean" as const,
    description: "Show receptor/ligand interactions after loading (default true).",
  },
};

const DOCKING_OUTPUT_SCHEMA = {
  type: "object" as const,
  additionalProperties: false as const,
  properties: {
    objects: { type: "json" as const, required: true as const, description: "Resolved receptor and loaded ligand objects." },
    result: {
      type: "json" as const,
      required: true as const,
      description:
        "Docking result: objectId, label, format, up to 32 poses with scores, and bounded interaction state when enabled.",
    },
  },
};

const CROSSLINKS_PARAMETERS = {
  structure: {
    type: "string" as const,
    required: true as const,
    description: "Label of the loaded structure the crosslink restraints refer to.",
  },
  path: {
    type: "string" as const,
    required: true as const,
    description: "Path to a crosslink restraint file, absolute or relative to the session cwd.",
  },
  maxDistanceA: {
    type: "number" as const,
    description: "Optional maximum allowed crosslink distance in Å (0.1–1000).",
  },
  showMarkers: {
    type: "boolean" as const,
    description: "Draw marker links on the structure (default true in MolStudio).",
  },
  label: { type: "string" as const, description: "Optional label for the crosslink overlay." },
};

const CROSSLINKS_OUTPUT_SCHEMA = {
  type: "object" as const,
  additionalProperties: false as const,
  properties: {
    objects: { type: "json" as const, required: true as const, description: "Resolved structure object." },
    result: {
      type: "json" as const,
      required: true as const,
      description:
        "Crosslink evaluation summary: totals, resolved/unresolved, satisfied/violated, violation rate, distances, and up to 50 links.",
    },
  },
};

function executeAnalyzeTool(
  registry: CommandRegistry,
): (args: BioAnalyzeArgs, exec: ToolRunContext) => Promise<{
  metric: AnalyzeMetric;
  objects: CommandJson;
  values: CommandJson;
}> {
  return async (args, exec) => {
    exec.signal.throwIfAborted();
    const session = requireAgent(exec.agent, BIO_ANALYZE_TOOL).session;
    const labels = args.labels.map((label) => label.trim());
    const requirement = ANALYZE_REQUIREMENTS[args.metric];
    if (labels.length !== requirement.kinds.length || labels.some((label) => label === "")) {
      throw new Error(
        `${BIO_ANALYZE_TOOL}: metric "${args.metric}" needs exactly ${requirement.kinds.length} non-empty label(s) `
          + `in the order ${requirement.roles.join(", ")}; got ${labels.length}.`,
      );
    }
    exec.signal.throwIfAborted();
    const result = await registry.request(
      session.id,
      { kind: "analyze", metric: args.metric, labels },
      { signal: exec.signal, timeoutMs: COMMAND_WAIT_MS },
    );
    if (!result.ok) throw new Error(analysisFailureText(BIO_ANALYZE_TOOL, args.metric, result));
    exec.signal.throwIfAborted();
    return {
      metric: args.metric,
      objects: payloadField(BIO_ANALYZE_TOOL, args.metric, result, "objects"),
      values: payloadField(BIO_ANALYZE_TOOL, args.metric, result, "values"),
    };
  };
}

function executeInteractionsTool(
  registry: CommandRegistry,
): (args: BioInteractionsArgs, exec: ToolRunContext) => Promise<{
  objects: CommandJson;
  interactions: CommandJson;
}> {
  return async (args, exec) => {
    exec.signal.throwIfAborted();
    const session = requireAgent(exec.agent, BIO_INTERACTIONS_TOOL).session;
    const target = args.target.trim();
    if (target === "") throw new Error(`${BIO_INTERACTIONS_TOOL}: target is empty.`);
    const ligand = args.ligand?.trim();
    if (ligand === "") throw new Error(`${BIO_INTERACTIONS_TOOL}: ligand is empty.`);
    if (ligand !== undefined && ligand.toLowerCase() === target.toLowerCase()) {
      throw new Error(`${BIO_INTERACTIONS_TOOL}: target and ligand must name different structures.`);
    }
    if (args.maxInteractions !== undefined && (
      !Number.isInteger(args.maxInteractions) || args.maxInteractions < 1 || args.maxInteractions > 1000
    )) {
      throw new Error(`${BIO_INTERACTIONS_TOOL}: maxInteractions must be an integer from 1 to 1000.`);
    }
    const kinds = args.kinds;
    if (kinds !== undefined && (kinds.length === 0 || kinds.length > INTERACTION_KINDS.length)) {
      throw new Error(`${BIO_INTERACTIONS_TOOL}: kinds must contain one to ${INTERACTION_KINDS.length} values.`);
    }
    exec.signal.throwIfAborted();
    const result = await registry.request(
      session.id,
      {
        kind: "interactions",
        target,
        ...(ligand === undefined ? {} : { ligand }),
        ...(args.scope === undefined ? {} : { scope: args.scope }),
        ...(kinds === undefined ? {} : { kinds: [...kinds] }),
        ...(args.maxInteractions === undefined ? {} : { maxInteractions: args.maxInteractions }),
      },
      { signal: exec.signal, timeoutMs: COMMAND_WAIT_MS },
    );
    if (!result.ok) throw new Error(analysisFailureText(BIO_INTERACTIONS_TOOL, target, result));
    exec.signal.throwIfAborted();
    return {
      objects: payloadField(BIO_INTERACTIONS_TOOL, target, result, "objects"),
      interactions: payloadField(BIO_INTERACTIONS_TOOL, target, result, "interactions"),
    };
  };
}

function executeFitTool(
  registry: CommandRegistry,
): (args: BioFitArgs, exec: ToolRunContext) => Promise<{
  objects: CommandJson;
  applyBest: boolean;
  result: CommandJson;
}> {
  return async (args, exec) => {
    exec.signal.throwIfAborted();
    const session = requireAgent(exec.agent, BIO_FIT_TOOL).session;
    const volume = args.volume.trim();
    const target = args.target.trim();
    if (volume === "" || target === "") {
      throw new Error(`${BIO_FIT_TOOL}: volume and target labels must be non-empty.`);
    }
    const applyBest = args.applyBest ?? true;
    exec.signal.throwIfAborted();
    const result = await registry.request(
      session.id,
      { kind: "fit", volume, target, applyBest },
      { signal: exec.signal, timeoutMs: COMMAND_WAIT_MS },
    );
    if (!result.ok) throw new Error(analysisFailureText(BIO_FIT_TOOL, target, result));
    exec.signal.throwIfAborted();
    return {
      objects: payloadField(BIO_FIT_TOOL, target, result, "objects"),
      applyBest,
      result: payloadField(BIO_FIT_TOOL, target, result, "result"),
    };
  };
}

function executeMorphTool(
  registry: CommandRegistry,
): (args: BioMorphArgs, exec: ToolRunContext) => Promise<{
  objects: CommandJson;
  result: CommandJson;
}> {
  return async (args, exec) => {
    exec.signal.throwIfAborted();
    const session = requireAgent(exec.agent, BIO_MORPH_TOOL).session;
    const from = args.from.trim();
    const to = args.to.trim();
    if (from === "" || to === "") throw new Error(`${BIO_MORPH_TOOL}: from and to labels must be non-empty.`);
    if (from.toLowerCase() === to.toLowerCase()) {
      throw new Error(`${BIO_MORPH_TOOL}: from and to must name different structures.`);
    }
    if (args.frames !== undefined && (
      !Number.isInteger(args.frames)
      || args.frames < MORPH_FRAME_RANGE.min
      || args.frames > MORPH_FRAME_RANGE.max
    )) {
      throw new Error(
        `${BIO_MORPH_TOOL}: frames must be an integer from ${MORPH_FRAME_RANGE.min} to ${MORPH_FRAME_RANGE.max}.`,
      );
    }
    exec.signal.throwIfAborted();
    const result = await registry.request(
      session.id,
      {
        kind: "morph",
        from,
        to,
        ...(args.frames === undefined ? {} : { frames: args.frames }),
        ...(args.method === undefined ? {} : { method: args.method }),
        ...(args.easing === undefined ? {} : { easing: args.easing }),
        ...(args.label === undefined ? {} : { label: args.label }),
      },
      { signal: exec.signal, timeoutMs: COMMAND_WAIT_MS },
    );
    if (!result.ok) throw new Error(analysisFailureText(BIO_MORPH_TOOL, `${from} -> ${to}`, result));
    exec.signal.throwIfAborted();
    return {
      objects: payloadField(BIO_MORPH_TOOL, from, result, "objects"),
      result: payloadField(BIO_MORPH_TOOL, from, result, "result"),
    };
  };
}

function absoluteToolPath(path: string, cwd: string | undefined, tool: string): string {
  if (isAbsolute(path)) return resolve(path);
  if (cwd === undefined || cwd === "") {
    throw new Error(`${tool}: "${path}" is relative but this session has no working directory; pass an absolute path`);
  }
  return resolve(cwd, path);
}

function executeDockingTool(
  ctx: Context,
  registry: CommandRegistry,
): (args: BioDockingArgs, exec: ToolRunContext) => Promise<{
  objects: CommandJson;
  result: CommandJson;
}> {
  return async (args, exec) => {
    exec.signal.throwIfAborted();
    const session = requireAgent(exec.agent, BIO_DOCKING_TOOL).session;
    const receptor = args.receptor.trim();
    if (receptor === "") throw new Error(`${BIO_DOCKING_TOOL}: receptor is empty.`);
    const ligand = absoluteToolPath(args.ligand, sessionCwdOf(ctx, session), BIO_DOCKING_TOOL);
    const detected = detectBioFile(ligand);
    const inferred = detected?.format.id === "pdbqt" || detected?.format.id === "sdf"
      ? detected.format.id
      : undefined;
    const format = args.format ?? inferred;
    if (format === undefined) {
      throw new Error(
        `${BIO_DOCKING_TOOL}: "${ligand}" is not a PDBQT or SDF docking-pose file; pass format to override.`,
      );
    }
    exec.signal.throwIfAborted();
    const result = await registry.request(
      session.id,
      {
        kind: "docking",
        receptor,
        ligand,
        format,
        ...(args.label === undefined ? {} : { label: args.label }),
        ...(args.showInteractions === undefined ? {} : { showInteractions: args.showInteractions }),
      },
      { signal: exec.signal, timeoutMs: COMMAND_WAIT_MS },
    );
    if (!result.ok) throw new Error(analysisFailureText(BIO_DOCKING_TOOL, receptor, result));
    exec.signal.throwIfAborted();
    return {
      objects: payloadField(BIO_DOCKING_TOOL, receptor, result, "objects"),
      result: payloadField(BIO_DOCKING_TOOL, receptor, result, "result"),
    };
  };
}

function executeCrosslinksTool(
  ctx: Context,
  registry: CommandRegistry,
): (args: BioCrosslinksArgs, exec: ToolRunContext) => Promise<{
  objects: CommandJson;
  result: CommandJson;
}> {
  return async (args, exec) => {
    exec.signal.throwIfAborted();
    const session = requireAgent(exec.agent, BIO_CROSSLINKS_TOOL).session;
    const structure = args.structure.trim();
    if (structure === "") throw new Error(`${BIO_CROSSLINKS_TOOL}: structure is empty.`);
    const path = absoluteToolPath(args.path, sessionCwdOf(ctx, session), BIO_CROSSLINKS_TOOL);
    if (args.maxDistanceA !== undefined && (
      !Number.isFinite(args.maxDistanceA) || args.maxDistanceA < 0.1 || args.maxDistanceA > 1000
    )) {
      throw new Error(`${BIO_CROSSLINKS_TOOL}: maxDistanceA must be between 0.1 and 1000.`);
    }
    exec.signal.throwIfAborted();
    const result = await registry.request(
      session.id,
      {
        kind: "crosslinks",
        structure,
        path,
        ...(args.maxDistanceA === undefined ? {} : { maxDistanceA: args.maxDistanceA }),
        ...(args.showMarkers === undefined ? {} : { showMarkers: args.showMarkers }),
        ...(args.label === undefined ? {} : { label: args.label }),
      },
      { signal: exec.signal, timeoutMs: COMMAND_WAIT_MS },
    );
    if (!result.ok) throw new Error(analysisFailureText(BIO_CROSSLINKS_TOOL, structure, result));
    exec.signal.throwIfAborted();
    return {
      objects: payloadField(BIO_CROSSLINKS_TOOL, structure, result, "objects"),
      result: payloadField(BIO_CROSSLINKS_TOOL, structure, result, "result"),
    };
  };
}

/**
 * Register the eight analysis/command tools against the host tool registry.
 *
 * Kept separate from {@link registerViewerTools} because the two need different
 * queues: a viewer tool only queues an open, while an analysis tool parks a
 * request and awaits a result. Both are registered by the plugin entry from the
 * same effect, so unloading releases them together.
 *
 * @param ctx - host plugin context (carries `tools`).
 * @param registry - the command registry the tools await answers from.
 * @returns a disposer that unregisters all eight tools.
 */
export function registerAnalysisTools(ctx: Context, registry: CommandRegistry): () => void {
  const tools = ctx.get("tools");
  if (tools === undefined) {
    const names = [
      BIO_MEASURE_TOOL,
      BIO_ALIGN_TOOL,
      BIO_ANALYZE_TOOL,
      BIO_INTERACTIONS_TOOL,
      BIO_FIT_TOOL,
      BIO_MORPH_TOOL,
      BIO_DOCKING_TOOL,
      BIO_CROSSLINKS_TOOL,
    ].join(", ");
    ctx.logger.warn(
      `[dsh-bioviewer] no tool registry on this host; the analysis tools (${names}) are not registered`,
    );
    return () => {};
  }

  const disposeMeasure = tools.register(defineTool({
    name: BIO_MEASURE_TOOL,
    description:
      "Measure the objects already loaded in this session's BioViewer and return MolStudio's numbers as a JSON object. "
      + "This is the only way to read analysis values: bio_open / bio_add only put objects on screen. "
      + `Metrics: ${MEASURE_METRICS.map((metric) => `${metric} (${METRIC_HELP[metric]})`).join(", ")}. `
      + LABEL_ORDER_HELP
      + "Labels are the titles bio_open / bio_add reported, or the label shown on the canvas; the database loader's own label is also matched. "
      + "The objects must already be loaded in the calling session's BioViewer. "
      + `The call waits up to ${COMMAND_WAIT_MS / 1000} s and fails with a readable error when no client is connected, `
      + "a label is missing or has the wrong kind, the engine rejects the measurement, or the wait expires. "
      + `For metric "trajectory", RMSD/Rg/times cover at most the first ${TRAJECTORY_ANALYSIS_MAX_FRAMES} frames and the per-residue RMSF profile is sampled to at most ${TRAJECTORY_ANALYSIS_MAX_PROFILE_POINTS} points; the full pairwise matrix is not returned. `
      + "It does not open a tab and does not change the view.",
    parameters: MEASURE_PARAMETERS,
    output: {
      schema: MEASURE_OUTPUT_SCHEMA,
      render: textRender((v: BioMeasureResult) =>
        JSON.stringify({ metric: v.metric, objects: v.objects, values: v.values }),
      ),
    },
    execute: executeMeasureTool(registry),
  }));

  const disposeAlign = tools.register(defineTool({
    name: BIO_ALIGN_TOOL,
    description:
      "Superpose one or more mobile structures onto a reference structure in this session's BioViewer "
      + "and return the per-mobile RMSD, aligned residue count, TM-score and sequence identity as JSON. "
      + "This applies the transform to the live canvas (it is the same superposition the toolbar runs), unlike bio_measure, which only reads. "
      + "Labels are the titles bio_open / bio_add reported, or the label shown on the canvas. "
      + "The default method is us-align; tm-align and sequence are also available. "
      + `The call waits up to ${COMMAND_WAIT_MS / 1000} s and fails with a readable error when no client is connected, `
      + "a label is missing or is not a structure, the engine rejects the alignment, or the wait expires.",
    parameters: ALIGN_PARAMETERS,
    output: {
      schema: ALIGN_OUTPUT_SCHEMA,
      render: textRender((v: BioAlignResult) =>
        JSON.stringify({ method: v.method, reference: v.reference, mobiles: v.mobiles, results: v.results }),
      ),
    },
    execute: executeAlignTool(registry),
  }));

  const disposeAnalyze = tools.register(defineTool({
    name: BIO_ANALYZE_TOOL,
    description:
      "Run MolStudio analyses on objects already loaded in this session's BioViewer and return bounded JSON. "
      + `Metrics: ${ANALYZE_METRICS.map((metric) => `${metric} (${ANALYZE_HELP[metric]})`).join("; ")}. `
      + "Label order: sasa/pockets/water-check = [structure]; volume = [volume]; waters/daq = [structure, volume]. "
      + "Use bio_open / bio_add to load the objects first. Labels are the titles those tools reported or the canvas labels. "
      + `Waits up to ${COMMAND_WAIT_MS / 1000} s; large arrays are capped and flagged with *Truncated.`,
    parameters: ANALYZE_PARAMETERS,
    output: {
      schema: ANALYZE_OUTPUT_SCHEMA,
      render: textRender((v: { metric: string; objects: CommandJson; values: CommandJson }) =>
        JSON.stringify({ metric: v.metric, objects: v.objects, values: v.values }),
      ),
    },
    execute: executeAnalyzeTool(registry),
  }));

  const disposeInteractions = tools.register(defineTool({
    name: BIO_INTERACTIONS_TOOL,
    description:
      "Detect non-covalent interactions in the live BioViewer. With only target, runs MolStudio.detectInteractions on that structure; "
      + "with target + ligand, treats target as the receptor and detects receptor/ligand docking interactions. "
      + "Returns counts by kind and up to 200 contacts (chain/residue/atom endpoints, distance, optional angle). "
      + "This updates the viewer's interaction overlay, like the toolbar action.",
    parameters: INTERACTIONS_PARAMETERS,
    output: {
      schema: INTERACTIONS_OUTPUT_SCHEMA,
      render: textRender((v: { objects: CommandJson; interactions: CommandJson }) => JSON.stringify(v)),
    },
    execute: executeInteractionsTool(registry),
  }));

  const disposeFit = tools.register(defineTool({
    name: BIO_FIT_TOOL,
    description:
      "Fit a loaded structure or volume into a reference density map with MolStudio.fitToMap (FlashVESPER). "
      + "By default the best pose is applied to the live target; pass applyBest=false to report scores without moving it. "
      + "Returns backend metadata and up to 10 poses with rank, euler angles, translation, matrix, score, zScore, cc, pcc and overlap.",
    parameters: FIT_PARAMETERS,
    output: {
      schema: FIT_OUTPUT_SCHEMA,
      render: textRender((v: { objects: CommandJson; applyBest: boolean; result: CommandJson }) => JSON.stringify(v)),
    },
    execute: executeFitTool(registry),
  }));

  const disposeMorph = tools.register(defineTool({
    name: BIO_MORPH_TOOL,
    description:
      "Generate a morph trajectory between two loaded structures with MolStudio.morphStructures. "
      + "Creates a new structure/frame object in the live viewer and returns its id, label, frame and atom counts, "
      + "up to 64 pairwise RMSDs, method, backend and elapsed time.",
    parameters: MORPH_PARAMETERS,
    output: {
      schema: MORPH_OUTPUT_SCHEMA,
      render: textRender((v: { objects: CommandJson; result: CommandJson }) => JSON.stringify(v)),
    },
    execute: executeMorphTool(registry),
  }));

  const disposeDocking = tools.register(defineTool({
    name: BIO_DOCKING_TOOL,
    description:
      "Load docking poses from a PDBQT or multi-pose SDF file onto a receptor already loaded in this session's BioViewer "
      + "(MolStudio.loadDockingPoses). Returns the new object, up to 32 pose scores and bounded interactions. "
      + "The file path may be absolute or relative to the session working directory.",
    parameters: DOCKING_PARAMETERS,
    output: {
      schema: DOCKING_OUTPUT_SCHEMA,
      render: textRender((v: { objects: CommandJson; result: CommandJson }) => JSON.stringify(v)),
    },
    execute: executeDockingTool(ctx, registry),
  }));

  const disposeCrosslinks = tools.register(defineTool({
    name: BIO_CROSSLINKS_TOOL,
    description:
      "Evaluate a crosslink restraint file against a structure loaded in this session's BioViewer (MolStudio.loadCrosslinks), "
      + "optionally drawing the links. Returns solved/violated counts, violation rate, distance summary and up to 50 links. "
      + "The file path may be absolute or relative to the session working directory.",
    parameters: CROSSLINKS_PARAMETERS,
    output: {
      schema: CROSSLINKS_OUTPUT_SCHEMA,
      render: textRender((v: { objects: CommandJson; result: CommandJson }) => JSON.stringify(v)),
    },
    execute: executeCrosslinksTool(ctx, registry),
  }));

  return () => {
    disposeCrosslinks();
    disposeDocking();
    disposeMorph();
    disposeFit();
    disposeInteractions();
    disposeAnalyze();
    disposeAlign();
    disposeMeasure();
  };
}
