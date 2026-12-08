/**
 * Pair an MD coordinate trajectory with a sibling topology/structure file.
 *
 * MolStudio's `loadTrajectory({ model, coordinates })` needs **two** inputs: a
 * topology (`.psf` / `.prmtop` / `.top`) or any structure format Mol* reads, plus
 * the coordinate stream (`.xtc` / `.trr` / `.dcd` / `.nc` / `.lammpstrj`). One
 * clicked file therefore is not enough, and a *directory* is not a file the host
 * will ever hand a viewer.
 *
 * So the rule is: list the clicked file's own directory, keep the siblings that
 * classify as a `model`, and let `@molstudio/core`'s `pairTrajectoryFiles` decide
 * — exact stem match first, then the longest common prefix, then the single
 * leftover. When nothing pairs, the message has to name the formats to add,
 * because "no topology" otherwise looks like a broken viewer.
 *
 * This lives in its own module because **both** entry points need it: the
 * file-tree viewer (`index.tsx` → `load()`) and an agent open
 * (`open-payload.ts`), which otherwise rejects a coordinate file as
 * unloadable on its own.
 *
 * @module dsh-bioviewer/client/trajectory
 */
import {
  classifyTrajectoryFile,
  pairTrajectoryFiles,
  type CoordinatesFormat,
  type TrajectoryModelFormat,
} from "@molstudio/core";
import { detectBioFile } from "../shared/formats";
import { baseName, parentDirOf } from "./paths";
import type { TrajectoryPayload } from "./payload";

/** One directory row, as far as pairing cares (`HostFsEntry` structurally). */
export interface TrajectoryDirEntry {
  readonly name: string;
  readonly path: string;
  readonly kind: "file" | "directory";
}

/** The two host capabilities pairing needs, injected so it stays testable. */
export interface TrajectoryPairDeps {
  /** List one directory level. `undefined` means "the session's cwd". */
  listDir(
    path: string | undefined,
    signal?: AbortSignal,
  ): Promise<{ readonly entries: readonly TrajectoryDirEntry[] }>;
  /** Read one file's bytes, already gunzipped when `gzip` is true. */
  readBytes(path: string, signal?: AbortSignal): Promise<{ readonly bytes: Uint8Array; readonly gzip: boolean }>;
}

/** Formats to add when nothing paired — the whole point of the error message. */
const TOPOLOGY_HINT = ".psf, .prmtop, .top, .gro or .pdb";

/**
 * Build the `kind: "trajectory"` payload for one clicked coordinate file.
 *
 * @param path - the coordinate file the user or the model asked for.
 * @param scope - the session scope; `cwd` is the fallback when the path has no
 * parent segment (a bare `traj.xtc` resolved against the session root).
 * @param deps - the host's directory listing and byte reading.
 * @throws when the path is not a coordinate trajectory, or when no sibling
 * topology/structure file pairs with it.
 */
export async function pairTrajectoryPayload(
  path: string,
  scope: { readonly cwd?: string },
  deps: TrajectoryPairDeps,
  signal?: AbortSignal,
): Promise<TrajectoryPayload> {
  const coordName = baseName(path);
  const coordInfo = classifyTrajectoryFile(coordName);
  if (coordInfo === null || coordInfo.role !== "coordinates") {
    throw new Error(`dsh-bioviewer: "${coordName}" is not a supported MD coordinate trajectory.`);
  }

  const dir = parentDirOf(path);
  const listing = await deps.listDir(dir === "" ? scope.cwd : dir, signal);
  const siblingModels = listing.entries.filter((entry) => {
    if (entry.kind !== "file" || entry.path === path) return false;
    const info = classifyTrajectoryFile(entry.name);
    return info?.role === "model";
  });

  const paired = pairTrajectoryFiles([{ name: coordName, path }, ...siblingModels]);
  const match = paired.pairs.find((pair) => pair.coordinates.path === path);
  if (match === undefined) {
    throw new Error(
      `dsh-bioviewer: "${coordName}" is an MD coordinate file and needs a matching topology or structure file (${TOPOLOGY_HINT}) in the same folder, or open it from the workspace "+" menu → Load trajectory.`,
    );
  }

  const [modelBytes, coordBytes] = await Promise.all([
    deps.readBytes(match.model.path, signal),
    deps.readBytes(path, signal),
  ]);
  const decoder = new TextDecoder();
  return {
    kind: "trajectory",
    path,
    title: detectBioFile(path)?.baseName ?? coordName,
    model: {
      label: match.model.name,
      format: match.modelFormat as TrajectoryModelFormat,
      data: match.modelIsBinary ? modelBytes.bytes : decoder.decode(modelBytes.bytes),
    },
    coordinates: {
      label: coordName,
      format: match.coordinatesFormat as CoordinatesFormat,
      data: match.coordinatesIsBinary ? coordBytes.bytes : decoder.decode(coordBytes.bytes),
    },
    gzip: modelBytes.gzip || coordBytes.gzip,
  };
}
