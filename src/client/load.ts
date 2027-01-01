/**
 * The single place where a viewer payload becomes a Mol* object.
 *
 * Kept free of React and of Mol*'s own types: `StudioLike` is a structural
 * slice of `@molstudio/core`'s `MolStudio`, so this module can be unit-tested
 * with a fake studio and without a WebGL context, and so the viewer component
 * never has to know which Mol* entry point a payload belongs to.
 *
 * Four payload families, four routes:
 *
 * - `kind: "bytes"` — a file we fetched ourselves. The format table in
 *   `../shared/formats` decides the entry point (`format.kind`) and the Mol*
 *   reader (`format.molstarFormat`).
 * - `kind: "structure"` — a database entry with no local bytes. MolStudio owns
 *   those loaders (`loadPdb` / `loadAlphaFoldDb` / `loadEmdb` /
 *   `loadXrayDensity`), including the network fetch, the author-recommended
 *   contour level for EMDB, and the 2Fo-Fc / Fo-Fc pair for X-ray density.
 * - `kind: "markers"` — a `.cmm` marker model, already parsed into MolStudio's
 *   own `MarkerSet` vocabulary by the descriptor. Each set becomes its own
 *   object, drawn *beside* whatever else is in the studio (prompt points over a
 *   density map is the point), so nothing but a same-label set is ever removed.
 * - `kind: "trajectory"` — a pre-paired topology + coordinates payload
 *   (`./trajectory.ts`).
 *
 * Loading is *replacing*: the host re-runs the descriptor's `load()` after
 * every successful model write, and the viewer's retry button goes through the
 * same path, so a second load of the same thing must not leave the previous
 * object in Mol*'s object list. `MolStudio` has no dedupe of its own (verified
 * in `@molstudio/core` 0.1.5), so a pre-existing object is removed first when
 * the studio exposes {@link StudioLike.getSnapshot} and {@link StudioLike.remove}
 * — matched on label *and* kind, so replacing a marker set can never delete a
 * structure that merely shares its name.
 */
import type {
  CoordinatesFormat,
  MarkerSet,
  StructureFormat,
  TrajectoryModelFormat,
} from "@molstudio/core";
import { isBinaryCifFile } from "../shared/formats";
import type { StructureSource } from "../shared/opens";
import type {
  BioViewerPayload,
  MarkersPayload,
  SequencePayload,
  StructurePayload,
  TrajectoryPayload,
  ViewerPayload,
} from "./payload";

/**
 * The slice of one Mol* object this adapter reads: enough to key a replacement.
 *
 * `kind` is `"structure" | "volume" | "markers"` on a real `MolStudio`
 * (`StudioObject` is a discriminated union, `@molstudio/core`
 * `src/types.ts:163`); it is optional here so an older shape — or a test double
 * that only tracks labels — still typechecks.
 */
export interface StudioObjectSummary {
  readonly id: string;
  readonly label: string;
  readonly kind?: string;
}

/**
 * The `MolStudio` surface this adapter drives. `MolStudio` itself satisfies
 * this structurally, and so does a test double.
 *
 * Every member beyond the two byte loaders is optional so a two-method double
 * still satisfies the type; a payload whose loader is missing is rejected with
 * a clear error rather than silently doing nothing.
 */
export interface StudioLike {
  loadStructure(options: { data: string | Uint8Array; label: string; format: string }): Promise<void>;
  loadVolume(options: { data: string | Uint8Array; label: string; format: string }): Promise<void>;
  /** Present on a real `MolStudio`; optional so a two-method fake still satisfies this type. */
  getSnapshot?(): { readonly objects: readonly StudioObjectSummary[] };
  /** Present on a real `MolStudio`; optional so a two-method fake still satisfies this type. */
  remove?(id: string): Promise<void>;
  /** `MolStudio.loadPdb`: downloads a PDB entry as BinaryCIF. */
  loadPdb?(id: string): Promise<void>;
  /** `MolStudio.loadAlphaFoldDb`: looks the accession up, then downloads its model. */
  loadAlphaFoldDb?(uniprotId: string): Promise<void>;
  /** `MolStudio.loadEmdb`: downloads the map and applies the author-recommended contour. */
  loadEmdb?(id: string): Promise<void>;
  /** `MolStudio.loadXrayDensity`: downloads X-ray 2Fo-Fc / Fo-Fc maps (and, with the flag, the model). */
  loadXrayDensity?(pdbId: string, options?: { includeStructure?: boolean }): Promise<unknown>;
  /** `MolStudio.loadPubChem`: downloads a PubChem compound by CID or name. */
  loadPubChem?(query: string): Promise<unknown>;
  /** `MolStudio.loadPdbCcd`: downloads a PDB Chemical Component Dictionary entry. */
  loadPdbCcd?(code: string): Promise<unknown>;
  /** `MolStudio.loadSmiles`: converts a SMILES string into a 3D conformer. */
  loadSmiles?(smiles: string): Promise<unknown>;
  /** `MolStudio.loadEsmAtlas`: downloads a predicted structure from Meta ESM Atlas. */
  loadEsmAtlas?(mgnifyId: string): Promise<unknown>;
  /** `MolStudio.loadPymolSession`: sandboxed read-only PyMOL `.pse` session import. */
  loadPymolSession?(options: { data: Uint8Array; label?: string }): Promise<unknown>;
  /** `MolStudio.loadMarkers`: adds one parsed marker set as its own shape object. */
  loadMarkers?(set: MarkerSet): Promise<void>;
  /** `MolStudio.loadTrajectory`: pairs a topology/structure with MD coordinates. */
  loadTrajectory?(options: {
    model: { data: string | Uint8Array; label: string; format: TrajectoryModelFormat };
    coordinates: { data: string | Uint8Array; label: string; format: CoordinatesFormat };
  }): Promise<unknown>;
  /** `MolStudio.loadMolViewSpec`: imports MolViewSpec v1 JSON or an `.mvsx` archive. */
  loadMolViewSpec?(
    input: string | Uint8Array,
    options?: { clear?: boolean; label?: string },
  ): Promise<{ readonly objectIds: readonly string[] }>;
  /** `MolStudio.loadStructureSequence`: loads ordered structural frames as one object. */
  loadStructureSequence?(options: {
    frames: readonly { data: string | Uint8Array; label: string; format: StructureFormat }[];
    label: string;
    sort?: "natural" | "none";
  }): Promise<void>;
}

/** One `TextDecoder` reused for every structure; `decode()` here is one-shot. */
const TEXT_DECODER = new TextDecoder();

/** Replacement includes removal AND loading; queuing only the loader would race removal. */
const pendingLoads = new WeakMap<StudioLike, Promise<unknown>>();

/**
 * Objects created by the last MolViewSpec import per studio and payload path.
 * MolViewSpec archives can create several structures, volumes and labels with
 * labels chosen by the spec, so neither a fixed title nor a label regex can
 * identify what a reload should replace. The loader's object ids can.
 */
const molviewSpecObjects = new WeakMap<StudioLike, Map<string, readonly string[]>>();

/**
 * The unwrapped `loadStructure` / `loadVolume` of a studio whose public methods
 * are guarded by {@link installStudioLoadGuard}. Calls that already performed
 * their replacement (everything in this module) use these to avoid queuing
 * behind themselves.
 */
const studioLoadOriginals = new WeakMap<
  StudioLike,
  {
    readonly loadStructure: StudioLike["loadStructure"];
    readonly loadVolume: StudioLike["loadVolume"];
  }
>();

/**
 * Serialize one studio mutation behind every load already queued for it.
 *
 * The returned promise rejects like `work`; the chain itself records only
 * settlement so one failure cannot poison or block the next load.
 */
function enqueueStudioLoad<T>(studio: StudioLike, work: () => Promise<T>): Promise<T> {
  const previous = pendingLoads.get(studio) ?? Promise.resolve();
  const next = previous.then(work);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  pendingLoads.set(studio, settled);
  void settled.then(() => {
    if (pendingLoads.get(studio) === settled) pendingLoads.delete(studio);
  });
  return next;
}

/**
 * Loads one payload into a Mol* studio.
 *
 * The data shape for a byte payload follows `format.kind`, because Mol* reads
 * the two families differently:
 *
 * - `"volume"` — the raw bytes are handed over untouched. Our volume formats
 *   are binary density-map containers (MRC/CCP4), and Mol*'s volume readers
 *   take the container bytes; decoding them as text would corrupt the map.
 * - `"structure"` / `"molecule"` — decoded to text, except Binary CIF
 *   (`.bcif`): Mol*'s mmCIF reader takes a `Uint8Array` as BinaryCIF and a
 *   `string` as text CIF, so decoding `.bcif` would corrupt the file.
 * - `"markers"` — rejected with a clear error: a `.cmm` file reaches Mol* as a
 *   `kind: "markers"` payload (each `<marker_set>` becomes its own object), so a
 *   bytes payload claiming this kind means the descriptor routed it wrong and
 *   loading it here would produce an empty viewer instead of a visible failure.
 *
 * The label a byte payload loads under is `payload.title` — the object name the
 * user sees in Mol*'s list — and it is also the identity a reload replaces.
 */
export function loadIntoStudio(studio: StudioLike, payload: ViewerPayload, signal?: AbortSignal): Promise<void> {
  return enqueueStudioLoad(studio, async () => {
    // MolStudio 0.1.4 publishes hierarchy snapshots with setTimeout(0)
    // (MolStudio.ts:187-195); 0.1.5 flushes a scheduled rebuild inside
    // `getSnapshot()`, but this build must also be correct on 0.1.4. Yield
    // before reading the replacement snapshot; 0.3.5 already discards a failed
    // load's partial node, so no stale object survives the read.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    signal?.throwIfAborted();
    if (payload.kind === "structure") {
      await loadDatabaseEntry(studio, payload);
    } else if (payload.kind === "markers") {
      await loadMarkerSets(studio, payload);
    } else if (payload.kind === "trajectory") {
      await loadTrajectoryEntry(studio, payload);
    } else if (payload.kind === "sequence") {
      await loadSequenceEntry(studio, payload);
    } else {
      await loadByteFile(studio, payload);
    }
  });
}

/**
 * Make a studio's own Add-object file picker obey the same replacement rule as
 * {@link loadIntoStudio}.
 *
 * `@molstudio/react` 0.7.0's `loadPickedFiles` (the built-in Open file / Open
 * folder dialog) calls `studio.loadStructure` / `studio.loadVolume` directly,
 * bypassing this module's "remove the same label+kind first" step. Without a
 * guard, loading the same PDB twice through that dialog leaves two objects in
 * the list. Wrapping those two public loaders queues them on the same chain as
 * agent reloads and removes the previous labels before delegating to the
 * original method.
 *
 * Call this once per live studio, when it mounts (`onTabReady` / `onReady`).
 */
export function installStudioLoadGuard(studio: StudioLike): void {
  if (studioLoadOriginals.has(studio)) return;
  const originals = {
    loadStructure: studio.loadStructure.bind(studio),
    loadVolume: studio.loadVolume.bind(studio),
  };
  studioLoadOriginals.set(studio, originals);

  studio.loadStructure = (options) =>
    enqueueStudioLoad(studio, async () => {
      await removeObjectsMatching(studio, [{ label: options.label, kind: "structure" }]);
      await originals.loadStructure(options);
    });

  studio.loadVolume = (options) =>
    enqueueStudioLoad(studio, async () => {
      const crystalLabels = crystallographyVolumeLabels(options.format, options.label);
      await removeObjectsMatching(
        studio,
        crystalLabels === undefined
          ? [{ label: options.label, kind: "volume" }]
          : crystalLabels.map((label) => ({ label, kind: "volume" })),
      );
      await originals.loadVolume(options);
    });
}

/** Call the unguarded loader when present: inside the queue a guarded wrapper would deadlock. */
function loadStructureUnwrapped(
  studio: StudioLike,
  options: Parameters<StudioLike["loadStructure"]>[0],
): Promise<void> {
  const original = studioLoadOriginals.get(studio)?.loadStructure;
  return original === undefined ? studio.loadStructure(options) : original(options);
}

/** Counterpart of {@link loadStructureUnwrapped} for volume loads. */
function loadVolumeUnwrapped(
  studio: StudioLike,
  options: Parameters<StudioLike["loadVolume"]>[0],
): Promise<void> {
  const original = studioLoadOriginals.get(studio)?.loadVolume;
  return original === undefined ? studio.loadVolume(options) : original(options);
}

/** The `kind: "bytes"` route: format-driven, unchanged by the database work. */
async function loadByteFile(studio: StudioLike, payload: BioViewerPayload): Promise<void> {
  const { bytes, format, title } = payload;

  if (format.kind === "markers") {
    throw new Error(
      `dsh-bioviewer: "${title}" is a marker file (${format.id}); marker files are rendered by the marker overlay, not by Mol*.`,
    );
  }
  if (format.kind === "trajectory") {
    throw new Error(
      `dsh-bioviewer: "${title}" is a trajectory coordinate file (${format.id}); pair it with a topology/structure file (.psf, .prmtop, .gro, .pdb) to load.`,
    );
  }
  if (format.kind === "session") {
    if (studio.loadPymolSession === undefined) {
      throw new Error(
        `dsh-bioviewer: this Mol* studio cannot load PyMOL sessions — loadPymolSession() is missing, so "${title}" was not loaded.`,
      );
    }
    await removeObjectsMatching(studio, [{ label: title, kind: "structure" }]);
    await studio.loadPymolSession({ data: bytes, label: title });
    return;
  }
  if (format.kind === "molviewspec") {
    if (studio.loadMolViewSpec === undefined) {
      throw new Error(
        `dsh-bioviewer: this Mol* studio cannot load MolViewSpec scenes — loadMolViewSpec() is missing, so "${title}" was not loaded.`,
      );
    }
    const key = `${format.id}\u0000${payload.path}`;
    const previous = molviewSpecObjects.get(studio)?.get(key);
    if (previous !== undefined) {
      const live = new Set(studio.getSnapshot?.().objects.map((object) => object.id) ?? []);
      for (const id of previous) {
        if (live.has(id)) await studio.remove?.(id);
      }
    }
    // `clear` defaults to true in MolStudio 0.8, which is right for a fresh tab
    // but wrong for `bio_add` and for reloading one tab beside the user's other
    // objects. Removing the ids recorded by the previous import is the
    // MolViewSpec-aware equivalent of the label+kind replacement used above.
    molviewSpecObjects.get(studio)?.delete(key);
    const result = await studio.loadMolViewSpec(payload.bytes, { clear: false, label: title });
    let tracked = molviewSpecObjects.get(studio);
    if (tracked === undefined) {
      tracked = new Map();
      molviewSpecObjects.set(studio, tracked);
    }
    tracked.set(key, [...result.objectIds]);
    return;
  }
  if (format.molstarFormat === "") {
    throw new Error(`dsh-bioviewer: format "${format.id}" has no Mol* reader id.`);
  }

  // Validation stays ahead of the removal so a rejected payload never mutates
  // the studio. A molecule loads as a structure too (Mol* models SDF/MOL2 as
  // structures), so only a volume format is keyed as a volume.
  // MTZ and structure-factor CIF are intercepted by `MolStudio.loadVolume`,
  // which synthesizes one volume per reflection channel under derived labels
  // (`<base> (2Fo-Fc)`, `<base> (Fo-Fc)`, …); the title alone never matches
  // them, so replace those derived labels instead (mirroring core 0.4's
  // stripping rules in `volume/crystallography.js`).
  const crystalLabels = crystallographyVolumeLabels(format.id, title);
  await removeObjectsMatching(
    studio,
    crystalLabels === undefined
      ? [{ label: title, kind: format.kind === "volume" ? "volume" : "structure" }]
      : crystalLabels.map((label) => ({ label, kind: "volume" })),
  );

  if (format.kind === "volume") {
    await loadVolumeUnwrapped(studio, { data: bytes, label: title, format: format.molstarFormat });
    return;
  }

  await loadStructureUnwrapped(studio, {
    data: structureData(payload),
    label: title,
    format: format.molstarFormat,
  });
}

/** Text CIF/PDB/SDF as a string; Binary CIF as the original bytes. */
function structureData(payload: BioViewerPayload): string | Uint8Array {
  return isBinaryCifFile(payload.path) ? payload.bytes : TEXT_DECODER.decode(payload.bytes);
}

/** The `kind: "structure"` route: hand the accession to MolStudio's own loader. */
async function loadDatabaseEntry(studio: StudioLike, payload: StructurePayload): Promise<void> {
  // Resolve the loader before anything else: a studio that cannot load this
  // entry must not delete the object that is already on screen.
  const load = databaseLoader(studio, payload);
  // PDB and AlphaFold entries are structures; EMDB is a density map and lands as
  // a volume (`loadEmdb` applies `DownloadDensity` and reads the result back out
  // of `plugin.managers.volume.hierarchy`, `packages/core/src/MolStudio.ts:295-304`;
  // `describeVolume` reports `kind: "volume"`, `:915`). X-ray density is a
  // mixed entry: the model (`loadPdb` under the uppercased id) plus two volumes
  // (`<ID> 2Fo-Fc` and `<ID> Fo-Fc`, `volume/crystallography.js`).
  const keys =
    payload.source === "xray"
      ? [
          ...structureLabels(studio, payload).map((label) => ({ label, kind: "structure" })),
          ...xrayVolumeLabels(payload.id).map((label) => ({ label, kind: "volume" })),
        ]
      : structureLabels(studio, payload).map((label) => ({
          label,
          kind: payload.source === "emdb" ? "volume" : "structure",
        }));
  await removeObjectsMatching(studio, keys);
  await load(payload.id);
}

/** The reflection-channel suffixes `MolStudio.loadMtz` generates for one label. */
const CRYSTALLOGRAPHY_SUFFIXES = ["2Fo-Fc", "Fo-Fc", "Anom", "Map"] as const;

/**
 * The labels `MolStudio.loadMtz` / `loadStructureFactors` synthesize for a
 * file title, or undefined for an ordinary single-object format.
 */
function crystallographyVolumeLabels(formatId: string, title: string): readonly string[] | undefined {
  let base: string | undefined;
  if (formatId === "mtz") base = title.replace(/\.mtz$/i, "") || "MTZ";
  else if (formatId === "sfcif") base = title.replace(/\.(sf\.?cif|sfcif|cif|ent)$/i, "") || "SF-CIF";
  if (base === undefined) return undefined;
  return CRYSTALLOGRAPHY_SUFFIXES.map((tag) => `${base} (${tag})`);
}

/** The two volume labels `MolStudio.loadXrayDensity` emits for a PDB id. */
function xrayVolumeLabels(id: string): readonly string[] {
  const upper = id.trim().toUpperCase();
  return [`${upper} 2Fo-Fc`, `${upper} Fo-Fc`];
}

/**
 * The `kind: "markers"` route: draw every set the file contained, in file order.
 *
 * Sets are additive on purpose — a marker model is drawn *over* whatever else
 * the studio holds (prompt points on a density map), so only an object carrying
 * the same label is replaced. That label is `set.label`, not the file title:
 * `MarkerSetShape` builds its shape node with `label: params.set.label`
 * (`packages/core/src/markers.ts:48,54`) and the snapshot reports the same field
 * (`packages/core/src/MolStudio.ts:939`), so — unlike the database loaders — the
 * label is fully predictable from the payload.
 */
async function loadMarkerSets(studio: StudioLike, payload: MarkersPayload): Promise<void> {
  // Resolve the loader and check the payload before any removal, so a payload
  // this studio cannot draw never deletes the drawing that is already there.
  const load = markerLoader(studio);
  if (payload.sets.length === 0) {
    throw new Error(
      `dsh-bioviewer: "${payload.title}" contains no marker sets, so there is nothing to draw.`,
    );
  }
  // Replace what this file drew last time, then draw everything it holds now.
  // The removal happens ONCE, before the first set: a file whose sets share a
  // label must still draw all of them, and a per-set removal would delete the
  // set drawn a moment earlier. Repeated labels are realistic — Chimera's own
  // default marker-set name is "markers", and a parser falls back to a default
  // when `name` is missing.
  const labels = new Set(payload.sets.map((set) => set.label));
  await removeObjectsMatching(
    studio,
    [...labels].map((label) => ({ label, kind: "markers" })),
  );
  for (const set of payload.sets) await load(set);
}

/** The `kind: "trajectory"` route: pair topology + coordinates via `MolStudio.loadTrajectory`. */
async function loadTrajectoryEntry(studio: StudioLike, payload: TrajectoryPayload): Promise<void> {
  if (studio.loadTrajectory === undefined) {
    throw new Error(
      `dsh-bioviewer: this Mol* studio cannot load MD trajectories — loadTrajectory() is missing, so "${payload.title}" was not loaded.`,
    );
  }
  await removeObjectsMatching(studio, [{ label: payload.title, kind: "structure" }]);
  await studio.loadTrajectory({
    model: payload.model,
    coordinates: payload.coordinates,
  });
}

/** The `kind: "sequence"` route: ordered frames merged by MolStudio. */
async function loadSequenceEntry(studio: StudioLike, payload: SequencePayload): Promise<void> {
  if (studio.loadStructureSequence === undefined) {
    throw new Error(
      `dsh-bioviewer: this Mol* studio cannot load structure sequences — loadStructureSequence() is missing, so "${payload.title}" was not loaded.`,
    );
  }
  await removeObjectsMatching(studio, [{ label: payload.title, kind: "structure" }]);
  await studio.loadStructureSequence({
    frames: payload.frames,
    label: payload.title,
    ...(payload.sort === undefined ? {} : { sort: payload.sort }),
  });
}

/** The marker loader, or a clear error naming the missing method. */
function markerLoader(studio: StudioLike): (set: MarkerSet) => Promise<void> {
  if (studio.loadMarkers === undefined) {
    throw new Error(
      "dsh-bioviewer: this Mol* studio cannot draw marker sets — loadMarkers() is missing, so the markers were not loaded.",
    );
  }
  return studio.loadMarkers.bind(studio);
}

/** The loader a structure payload needs, or a clear error naming the missing one. */
function databaseLoader(studio: StudioLike, payload: StructurePayload): (id: string) => Promise<void> {
  switch (payload.source) {
    case "pdb":
      if (studio.loadPdb !== undefined) return studio.loadPdb.bind(studio);
      break;
    case "alphafold":
      if (studio.loadAlphaFoldDb !== undefined) return studio.loadAlphaFoldDb.bind(studio);
      break;
    case "emdb":
      if (studio.loadEmdb !== undefined) return studio.loadEmdb.bind(studio);
      break;
    case "xray":
      if (studio.loadXrayDensity !== undefined) {
        const load = studio.loadXrayDensity.bind(studio);
        return async (id: string): Promise<void> => {
          await load(id, { includeStructure: true });
        };
      }
      break;
    case "pubchem":
      if (studio.loadPubChem !== undefined) {
        const load = studio.loadPubChem.bind(studio);
        return async (id: string): Promise<void> => {
          await load(id);
        };
      }
      break;
    case "ccd":
      if (studio.loadPdbCcd !== undefined) {
        const load = studio.loadPdbCcd.bind(studio);
        return async (id: string): Promise<void> => {
          await load(id);
        };
      }
      break;
    case "smiles":
      if (studio.loadSmiles !== undefined) {
        const load = studio.loadSmiles.bind(studio);
        return async (id: string): Promise<void> => {
          await load(id);
        };
      }
      break;
    case "esmatlas":
      if (studio.loadEsmAtlas !== undefined) {
        const load = studio.loadEsmAtlas.bind(studio);
        return async (id: string): Promise<void> => {
          await load(id);
        };
      }
      break;
  }
  throw new Error(
    `dsh-bioviewer: this Mol* studio cannot open ${payload.source} entries — ` +
      `${LOADER_NAME[payload.source]}() is missing, so "${payload.title}" was not loaded.`,
  );
}

/** The `MolStudio` member each source needs, for the missing-loader message. */
const LOADER_NAME = {
  pdb: "loadPdb",
  alphafold: "loadAlphaFoldDb",
  emdb: "loadEmdb",
  xray: "loadXrayDensity",
  pubchem: "loadPubChem",
  ccd: "loadPdbCcd",
  smiles: "loadSmiles",
  esmatlas: "loadEsmAtlas",
} as const;

/**
 * The labels a structure payload may already occupy in Mol*'s object list.
 *
 * The payload title is the primary key, but the database loaders take no label
 * — they name the object themselves, so matching the title alone would never
 * find the object a reload is replacing:
 *
 * - `loadPdb` labels the object with the uppercased id
 *   (`packages/core/src/MolStudio.ts:267-275`);
 * - `loadEmdb` produces a density-server label that MolStudio normalises to the
 *   uppercased id (`volumeName`, `packages/core/src/MolStudio.ts:375-380`);
 * - Published MolStudio 0.1.4 uses the AlphaFold API entry id (`AF-P00533-F1`)
 *   or `AF-<ID>` as a fallback (MolStudio.ts:277-286). Read existing labels in
 *   that accession's namespace instead of guessing a fragment/version suffix.
 *   The trailing hyphen keeps a different accession from matching.
 *
 * Every candidate is a label MolStudio itself can produce for this payload, so
 * a match means "this object is the one being replaced", not a fuzzy guess.
 *
 * Exported because the agent analysis commands address objects by the same
 * labels: a model that called `bio_open` on `pdb:1cbs` was told the title
 * `PDB 1CBS`, while the object on screen is labelled `1CBS`. Reusing this list
 * is what lets `bio_measure` find it, and keeps one definition of "the labels a
 * database entry can occupy".
 */
export function structureLabels(
  studio: Pick<StudioLike, "getSnapshot">,
  entry: { readonly source: StructureSource; readonly id: string; readonly title: string },
): readonly string[] {
  const id = entry.id.trim();
  switch (entry.source) {
    case "pdb":
      return [entry.title, id.toUpperCase()];
    case "alphafold": {
      const label = `AF-${id.toUpperCase()}`;
      const entries = studio.getSnapshot?.().objects
        .filter((object) => object.label.startsWith(`${label}-`))
        .map((object) => object.label) ?? [];
      return [entry.title, label, ...entries];
    }
    case "emdb":
      return [entry.title, normalizeEmdbLabel(id)];
    case "xray":
      return [entry.title, id.toUpperCase()];
    case "pubchem":
      return /^\d+$/.test(id)
        ? [entry.title, `CID ${id}`, `PubChem ${id}`, id]
        : [entry.title, `PubChem ${id}`, id];
    case "ccd":
      return [entry.title, `CCD ${id.toUpperCase()}`, id.toUpperCase()];
    case "smiles":
      return id.length <= 24 ? [entry.title, id] : [entry.title, id, `${id.slice(0, 21)}...`];
    case "esmatlas":
      return [entry.title, id.toUpperCase()];
  }
}

/** The uppercased `EMD-<n>` label `loadEmdb`/`volumeName` end up with. */
function normalizeEmdbLabel(id: string): string {
  const digits = /^(?:EMD-)?(\d+)$/i.exec(id);
  return digits === null ? id.toUpperCase() : `EMD-${digits[1]}`;
}

/** The Mol* object kinds an agent command can ask about. */
export type StudioObjectKind = "structure" | "volume" | "markers";

/**
 * The labels an agent-supplied label may correspond to.
 *
 * The caller has only the string the open tool reported (or the label it can
 * read off the canvas), not the payload that produced the object, so this
 * recognises the database titles {@link structureLabels} emits (`PDB 1CBS`,
 * `AlphaFold P00533`, `EMDB EMD-1234`, `X-ray Density 1CBS`) and the raw
 * accession forms. Every candidate still goes through `structureLabels`, so the
 * AlphaFold namespace rule (`AF-<accession>-…`) has exactly one implementation.
 */
export function agentLabelCandidates(
  studio: Pick<StudioLike, "getSnapshot">,
  label: string,
): readonly string[] {
  const wanted = label.trim();
  const candidates = new Set<string>([wanted]);
  if (wanted === "") return [];
  const titles: readonly (readonly [RegExp, StructureSource])[] = [
    [/^pdb\s+(.+)$/i, "pdb"],
    [/^alphafold\s+(.+)$/i, "alphafold"],
    [/^emdb\s+(.+)$/i, "emdb"],
    [/^x-?ray(?:\s+density)?\s+(.+)$/i, "xray"],
    [/^pubchem\s+(.+)$/i, "pubchem"],
    [/^ccd\s+(.+)$/i, "ccd"],
    [/^smiles\s+(.+)$/i, "smiles"],
    [/^esm\s*atlas\s+(.+)$/i, "esmatlas"],
  ];
  for (const [pattern, source] of titles) {
    const match = pattern.exec(wanted);
    if (match?.[1] !== undefined) {
      for (const candidate of structureLabels(studio, { source, id: match[1], title: wanted })) {
        candidates.add(candidate);
      }
    }
  }
  if (/^[0-9][A-Za-z0-9]{3}$/.test(wanted)) {
    for (const candidate of structureLabels(studio, { source: "pdb", id: wanted, title: wanted })) {
      candidates.add(candidate);
    }
  }
  const alphafold = /^AF-([A-Za-z0-9]+)(?:-\d+)?$/i.exec(wanted);
  if (alphafold?.[1] !== undefined) {
    for (const candidate of structureLabels(studio, {
      source: "alphafold",
      id: alphafold[1],
      title: wanted,
    })) {
      candidates.add(candidate);
    }
  }
  if (/^(?:EMD-)?\d+$/i.test(wanted)) {
    for (const candidate of structureLabels(studio, { source: "emdb", id: wanted, title: wanted })) {
      candidates.add(candidate);
    }
  }
  return [...candidates];
}

/** Why one agent label did not resolve to exactly one object. */
export type StudioLookupFailure = "missing" | "wrong-kind" | "ambiguous" | "unavailable";

/** The resolved object, or the failure plus every object the label did match. */
export type StudioObjectMatch =
  | { readonly ok: true; readonly object: StudioObjectSummary }
  | {
      readonly ok: false;
      readonly reason: StudioLookupFailure;
      readonly candidates: readonly StudioObjectSummary[];
    };

/**
 * Resolve one agent-supplied label against the live studio.
 *
 * Matching is exact first, then case-insensitive: labels are user-visible, and
 * a model retyping `1CBS` as `1cbs` should not be told the object is missing.
 * The candidate list is the label as typed plus every database form
 * {@link agentLabelCandidates} knows, because a database loader names its object
 * itself and the reported title is not that name.
 *
 * `expectedKind` applies the same fallback as {@link removeObjectsMatching}: a
 * studio that does not report `kind` matches on the label alone, so an older
 * shape (or a test double) degrades to label matching rather than resolving
 * nothing.
 *
 * Ambiguity is a failure on purpose. Two objects of the right kind under one
 * label means the engine would score whichever one this function happened to
 * pick first — a wrong number returned silently, which is the worst outcome for
 * a measurement tool.
 */
export function resolveStudioObject(
  studio: Pick<StudioLike, "getSnapshot">,
  label: string,
  expectedKind: StudioObjectKind,
): StudioObjectMatch {
  const snapshot = studio.getSnapshot?.();
  if (snapshot === undefined) return { ok: false, reason: "unavailable", candidates: [] };
  const wanted = label.trim();
  if (wanted === "") return { ok: false, reason: "missing", candidates: [] };

  const labels = agentLabelCandidates(studio, wanted);
  const objects = [...snapshot.objects];
  let matches = objects.filter((object) => labels.includes(object.label));
  if (matches.length === 0) {
    const lower = new Set(labels.map((candidate) => candidate.toLowerCase()));
    matches = objects.filter((object) => lower.has(object.label.toLowerCase()));
  }
  // The candidate set can name the same label twice; one object per id.
  const unique = [...new Map(matches.map((object) => [object.id, object])).values()];
  const rightKind = unique.filter(
    (object) => object.kind === undefined || object.kind === expectedKind,
  );
  if (rightKind.length === 1) return { ok: true, object: rightKind[0]! };
  if (rightKind.length > 1) return { ok: false, reason: "ambiguous", candidates: rightKind };
  if (unique.length > 0) return { ok: false, reason: "wrong-kind", candidates: unique };
  return { ok: false, reason: "missing", candidates: [] };
}

/** One object identity: the label a payload loads under, and what it will be. */
interface ObjectKey {
  readonly label: string;
  readonly kind: string;
}

/**
 * Drops every object a payload's load is about to replace.
 *
 * Matched on label AND kind, never on the label alone: labels are user-visible
 * names, so a structure a user happened to call `markers` must not vanish
 * because a marker set with that label is drawn (verifier finding F3). The
 * plugin's own labels are disjoint today — a file basename ending in `.cmm`
 * versus a structure basename — but that disjointness is invisible, so the key
 * states it instead of relying on it.
 *
 * A studio that does not report `kind` falls back to a label-only match:
 * removing nothing would silently stop replacing, which is the worse failure.
 */
async function removeObjectsMatching(studio: StudioLike, keys: readonly ObjectKey[]): Promise<void> {
  const snapshot = studio.getSnapshot?.();
  const remove = studio.remove?.bind(studio);
  if (snapshot === undefined || remove === undefined) return;
  // Copy first: `remove` mutates the very state tree the snapshot came from,
  // and iterating the live list would skip every other match.
  for (const object of [...snapshot.objects]) {
    const matches = keys.some(
      (key) => key.label === object.label && (object.kind === undefined || object.kind === key.kind),
    );
    if (matches) await remove(object.id);
  }
}
