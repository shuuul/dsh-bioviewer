import type {
  CoordinatesFormat,
  MarkerSet,
  StructureFormat,
  TrajectoryModelFormat,
} from "@molstudio/core";
import type { StructureSource } from "../shared/opens";
import type { BioFormat } from "../shared/formats";

/**
 * What a bio file viewer's `load()` hands to its component.
 *
 * The descriptor uses `fetchStrategy: 'custom'`, so the host never reads the
 * file itself: it calls `load(path, scope, signal)` and passes the resolved
 * value through as `customData`. Keeping the payload as one plain object means
 * the component is a pure renderer with no fetch of its own — which is also
 * what makes the host's automatic reload (it re-runs the same `load()` after a
 * successful `write`/`edit`) and its `AbortSignal` actually work.
 */
export interface BioViewerPayload {
  /** Discriminant: this payload carries bytes we fetched ourselves. */
  readonly kind: "bytes";
  /** Absolute or session-relative path exactly as the host reported it. */
  readonly path: string;
  /** Display name, usually the basename. */
  readonly title: string;
  /** Detected format; drives which Mol* reader runs. */
  readonly format: BioFormat;
  /** Raw file bytes, already gunzipped when `gzip` is true. */
  readonly bytes: Uint8Array;
  /** Whether the file arrived gzip-compressed (kept for the UI to report). */
  readonly gzip: boolean;
}

/**
 * A structure that lives in a database rather than on disk.
 *
 * There are no bytes to carry: MolStudio owns these loaders (`loadPdb`,
 * `loadAlphaFoldDb`, `loadEmdb`), including the network fetch and, for EMDB,
 * the author-recommended contour level. The payload therefore carries only the
 * accession.
 */
export interface StructurePayload {
  /** Discriminant: this payload names a database entry. */
  readonly kind: "structure";
  readonly source: StructureSource;
  /** Accession exactly as the loader expects it (`1CBS`, `P00533`, `EMD-1234`). */
  readonly id: string;
  /** Display title, e.g. `PDB 1CBS`. */
  readonly title: string;
}

/**
 * A Chimera marker model, already parsed into MolStudio's own vocabulary.
 *
 * Parsing happens in `load()` rather than in the component so a malformed file
 * fails through the host's normal error path, and so the payload is plain data.
 * A `.cmm` file may hold several `<marker_set>` elements; each becomes one
 * object in the viewer.
 */
export interface MarkersPayload {
  /** Discriminant: this payload holds parsed marker sets. */
  readonly kind: "markers";
  readonly path: string;
  readonly title: string;
  /** One entry per `<marker_set>`, in file order. */
  readonly sets: readonly MarkerSet[];
  /** Whether the file arrived gzip-compressed (kept for the UI to report). */
  readonly gzip: boolean;
}

/**
 * A paired MD trajectory (topology/structure + coordinates), resolved either by
 * sibling auto-pairing when clicking a coordinate file or from an agent open.
 */
export interface TrajectoryPayload {
  readonly kind: "trajectory";
  readonly path: string;
  readonly title: string;
  readonly model: {
    readonly label: string;
    readonly format: TrajectoryModelFormat;
    readonly data: string | Uint8Array;
  };
  readonly coordinates: {
    readonly label: string;
    readonly format: CoordinatesFormat;
    readonly data: string | Uint8Array;
  };
  readonly gzip: boolean;
}

/** An ordered set of structural files loaded as one multi-frame sequence. */
export interface SequencePayload {
  readonly kind: "sequence";
  /** The first frame's path, used as the stable reload identity. */
  readonly path: string;
  readonly title: string;
  readonly frames: readonly {
    readonly label: string;
    readonly format: StructureFormat;
    readonly data: string | Uint8Array;
  }[];
  readonly sort?: "natural" | "none";
  readonly gzip: boolean;
}

/** Everything a bio viewer component can be asked to render. */
export type ViewerPayload =
  | BioViewerPayload
  | StructurePayload
  | MarkersPayload
  | TrajectoryPayload
  | SequencePayload;
