/**
 * The model-facing `bio_open`, `bio_add`, `bio_measure` and `bio_align` tools.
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
 * `bio_measure` and `bio_align` use the analysis round trip instead
 * (`./commands.ts`): the tool parks a command and awaits the client's numbers,
 * bounded by `COMMAND_WAIT_MS`. They only ever read the live studio — nothing
 * is opened, and a metric does not repaint the user's canvas.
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
// Type-only: brings in the `ctx.workingDirectory` augmentation. The service is
// a host package (present in any deployment that can run this plugin), and the
// import is erased at build time — the plugin never value-imports it.
import type {} from "@deepseek-ai/dsh-working-directory";
import {
  ALIGN_METHODS,
  labelsAreDistinct,
  MEASURE_METRICS,
  MEASURE_REQUIREMENTS,
  metricNeedsDistinctLabels,
  MAX_COMMAND_LABELS,
  TRAJECTORY_ANALYSIS_MAX_FRAMES,
  TRAJECTORY_ANALYSIS_MAX_PROFILE_POINTS,
  type AlignMethod,
  type CommandJson,
  type CommandResult,
  type MeasureMetric,
} from "../shared/commands";
import { supportedExtensionsText, type OpenMode } from "../shared/opens";
import { COMMAND_WAIT_MS, type CommandRegistry } from "./commands";
import type { OpenRegistry } from "./registry";
import { resolveOpen } from "./target";

/** The tool name the model sees for a new tab. */
export const BIO_OPEN_TOOL = "bio_open";
/** The tool name the model sees for stacking into the live viewer. */
export const BIO_ADD_TOOL = "bio_add";
/** The tool name the model sees for measuring the live viewer. */
export const BIO_MEASURE_TOOL = "bio_measure";
/** The tool name the model sees for superposing structures in the live viewer. */
export const BIO_ALIGN_TOOL = "bio_align";

/** The tool's parameters (mirrors `parameters` below). */
interface BioOpenArgs {
  readonly target: string;
  readonly title?: string;
}

/** The canonical value both tools return (mirrors `output.schema` below). */
interface BioOpenResult {
  readonly kind: "file" | "structure";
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
    kind: { type: "string" as const, required: true as const, description: "What was opened: file | structure." },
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

  return () => {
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

/**
 * Register `bio_measure` and `bio_align` against the host tool registry.
 *
 * Kept separate from {@link registerViewerTools} because the two need different
 * queues: a viewer tool only queues an open, while an analysis tool parks a
 * request and awaits a result. Both are registered by the plugin entry from the
 * same effect, so unloading releases them together.
 *
 * @param ctx - host plugin context (carries `tools`).
 * @param registry - the command registry the tools await answers from.
 * @returns a disposer that unregisters both tools.
 */
export function registerAnalysisTools(ctx: Context, registry: CommandRegistry): () => void {
  const tools = ctx.get("tools");
  if (tools === undefined) {
    ctx.logger.warn(
      `[dsh-bioviewer] no tool registry on this host; the ${BIO_MEASURE_TOOL} and ${BIO_ALIGN_TOOL} tools are not registered`,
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

  return () => {
    disposeAlign();
    disposeMeasure();
  };
}
