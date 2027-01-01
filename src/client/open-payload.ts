/**
 * Turn an agent `OpenRequest` into a `ViewerPayload` the studio can load.
 *
 * Database entries need no fetch. Files go through the same byte route the
 * file-viewer descriptor uses, so a `.gz` is inflated and a `.cmm` is parsed
 * before `loadIntoStudio` sees them.
 *
 * @module dsh-bioviewer/client/open-payload
 */
import type { StructureFormat } from "@molstudio/core";
import { detectBioFile } from "../shared/formats";
import { unsupportedPathReason, type OpenRequest } from "../shared/opens";
import { parseCmmMarkerSets } from "./cmm";
import type { TrajectoryPayload, ViewerPayload } from "./payload";

export type ReadBioFile = (
  path: string,
  signal?: AbortSignal,
) => Promise<{ bytes: Uint8Array; gzip: boolean }>;

/**
 * Build a paired MD trajectory payload for one coordinate file.
 *
 * A coordinate trajectory cannot be loaded from its own bytes: it needs a
 * topology/structure sibling (`./trajectory.ts` resolves the pair). Injected so
 * this module stays independent of the host routes, and optional so a caller
 * without directory listing (an old host, or a fake in a test) degrades to a
 * readable error instead of a wrong load.
 */
export type PairTrajectory = (path: string, signal?: AbortSignal) => Promise<TrajectoryPayload>;

/** Build the payload `loadIntoStudio` expects for one queued request. */
export async function payloadFromOpenRequest(
  request: OpenRequest,
  readFile: ReadBioFile,
  signal?: AbortSignal,
  pair?: PairTrajectory,
): Promise<ViewerPayload> {
  if (request.kind === "structure") {
    return { kind: "structure", source: request.source, id: request.id, title: request.title };
  }
  if (request.kind === "sequence") {
    const frames: {
      label: string;
      format: StructureFormat;
      data: string | Uint8Array;
    }[] = [];
    let gzip = false;
    for (const path of request.paths) {
      const detected = detectBioFile(path);
      if (
        detected === undefined
        || (detected.format.kind !== "structure" && detected.format.kind !== "molecule")
      ) {
        throw new Error(
          `"${path}" is not a structure or molecule file that can be loaded as a sequence frame.`,
        );
      }
      const read = await readFile(path, signal);
      gzip = gzip || read.gzip;
      frames.push({
        label: detected.baseName,
        format: detected.format.molstarFormat as StructureFormat,
        data: path.toLowerCase().endsWith(".bcif") || path.toLowerCase().endsWith(".bcif.gz")
          ? read.bytes
          : new TextDecoder().decode(read.bytes),
      });
    }
    return {
      kind: "sequence",
      path: request.paths[0]!,
      title: request.title,
      frames,
      ...(request.sort === undefined ? {} : { sort: request.sort }),
      gzip,
    };
  }
  const detected = detectBioFile(request.path);
  if (detected === undefined) {
    throw new Error(unsupportedPathReason(request.path) ?? `"${request.path}" is not a supported biomolecular file`);
  }
  if (detected.format.kind === "trajectory") {
    // Pairing needs the directory listing, not this file's bytes.
    if (pair === undefined) {
      throw new Error(
        `dsh-bioviewer: "${request.path}" is an MD coordinate file and needs a topology sibling (.psf, .prmtop, .top, .gro or .pdb) in the same folder; this host cannot list directories, so open it from the workspace "+" menu instead.`,
      );
    }
    return pair(request.path, signal);
  }
  const { bytes, gzip } = await readFile(request.path, signal);
  if (detected.format.kind === "markers") {
    return {
      kind: "markers",
      path: request.path,
      title: request.title,
      sets: parseCmmMarkerSets(new TextDecoder().decode(bytes), request.title),
      gzip,
    };
  }
  return {
    kind: "bytes",
    path: request.path,
    title: request.title,
    format: detected.format,
    bytes,
    gzip,
  };
}
