/**
 * The trajectory pairer: one clicked coordinate file, one sibling topology.
 *
 * Worth its own file because the rule has three branches (exact stem, longest
 * common prefix, single leftover), because two different callers use it (the
 * file-tree viewer and an agent open), and because every "nothing paired" path
 * has to produce a message that names the formats to add — a coordinate file
 * with no topology is otherwise indistinguishable from a broken viewer.
 */
import { describe, expect, test } from "bun:test";
import { payloadFromOpenRequest } from "../src/client/open-payload";
import type { OpenRequest } from "../src/shared/opens";
import { pairTrajectoryPayload, type TrajectoryDirEntry } from "../src/client/trajectory";

const text = (value: string): Uint8Array => new TextEncoder().encode(value);

/** A directory listing plus a byte store, i.e. the two host capabilities. */
function fakeFs(files: Record<string, string | Uint8Array>) {
  const reads: string[] = [];
  const listings: string[] = [];
  const deps = {
    async listDir(path: string | undefined): Promise<{ entries: TrajectoryDirEntry[] }> {
      listings.push(path ?? "<cwd>");
      const dir = path ?? "";
      const entries: TrajectoryDirEntry[] = Object.keys(files)
        .filter((full) => {
          const at = Math.max(full.lastIndexOf("/"), full.lastIndexOf("\\"));
          return (at === -1 ? "" : full.slice(0, at)) === dir;
        })
        .map((full) => ({
          name: full.slice(Math.max(full.lastIndexOf("/"), full.lastIndexOf("\\")) + 1),
          path: full,
          kind: "file" as const,
        }));
      return { entries };
    },
    async readBytes(path: string): Promise<{ bytes: Uint8Array; gzip: boolean }> {
      reads.push(path);
      const value = files[path];
      if (value === undefined) throw new Error(`no such file: ${path}`);
      return { bytes: typeof value === "string" ? text(value) : value, gzip: false };
    },
  };
  return { deps, reads, listings };
}

describe("pairTrajectoryPayload", () => {
  test("pairs a coordinate file with the sibling that shares its stem", () => {
    const { deps, reads } = fakeFs({
      "/md/system.pdb": "ATOM      1  N   ALA A   1       1.000   2.000   3.000\n",
      "/md/system.lammpstrj": "ITEM: TIMESTEP\n0\n",
      "/md/notes.txt": "not a model",
    });

    return pairTrajectoryPayload("/md/system.lammpstrj", {}, deps).then((payload) => {
      expect(payload.kind).toBe("trajectory");
      expect(payload.path).toBe("/md/system.lammpstrj");
      // The title keeps its extension: it is what the user clicked.
      expect(payload.title).toBe("system.lammpstrj");
      expect(payload.model.label).toBe("system.pdb");
      expect(payload.model.format).toBe("pdb");
      // Text formats are handed over decoded: MolStudio's loaders take strings.
      expect(typeof payload.model.data).toBe("string");
      expect(payload.coordinates.label).toBe("system.lammpstrj");
      expect(payload.coordinates.format).toBe("lammpstrj");
      expect(typeof payload.coordinates.data).toBe("string");
      expect(payload.gzip).toBe(false);
      // Only the pair's two files are read — never the whole directory.
      expect(reads.sort()).toEqual(["/md/system.lammpstrj", "/md/system.pdb"]);
    });
  });

  test("prefers a topology over a structure when both share the stem", () => {
    // `formatPriority`: psf/prmtop/top beat gro/lammps_data, which beat the rest.
    const { deps } = fakeFs({
      "/md/run.pdb": "ATOM\n",
      "/md/run.psf": "PSF\n",
      "/md/run.xtc": new Uint8Array([1, 2, 3]),
    });
    return pairTrajectoryPayload("/md/run.xtc", {}, deps).then((payload) => {
      expect(payload.model.format).toBe("psf");
    });
  });

  test("falls back to a common prefix when no stem matches", () => {
    const { deps } = fakeFs({
      "/md/complex_topol.pdb": "ATOM\n",
      "/md/complex_traj.xtc": new Uint8Array([1, 2, 3]),
    });
    return pairTrajectoryPayload("/md/complex_traj.xtc", {}, deps).then((payload) => {
      expect(payload.model.label).toBe("complex_topol.pdb");
      // Binary coordinates stay bytes: decoding an XTC would corrupt it.
      expect(payload.coordinates.data).toBeInstanceOf(Uint8Array);
    });
  });

  test("names the formats to add when nothing pairs", () => {
    const { deps } = fakeFs({ "/md/traj.dcd": new Uint8Array([1]), "/md/readme.md": "x" });
    return expect(pairTrajectoryPayload("/md/traj.dcd", {}, deps)).rejects.toThrow(
      /needs a matching topology or structure file \(\.psf, \.prmtop, \.top, \.gro or \.pdb\)/,
    );
  });

  test("rejects a file that is not a coordinate trajectory", () => {
    const { deps } = fakeFs({ "/md/system.pdb": "ATOM\n" });
    return expect(pairTrajectoryPayload("/md/system.pdb", {}, deps)).rejects.toThrow(
      /is not a supported MD coordinate trajectory/,
    );
  });

  test("asks for the session cwd when the path has no directory", async () => {
    const { deps, listings } = fakeFs({ "traj.lammpstrj": "ITEM\n", "model.pdb": "ATOM\n" });
    // A bare filename resolves against the session cwd, and the pairer lists
    // that directory — the fake only stores root-level names, so this asserts
    // the request rather than a pair it cannot return.
    await expect(pairTrajectoryPayload("traj.lammpstrj", { cwd: "/work" }, deps)).rejects.toThrow(
      /needs a matching topology or structure file/,
    );
    expect(listings).toEqual(["/work"]);
  });
});

describe("payloadFromOpenRequest with a trajectory", () => {
  const request: OpenRequest = {
    kind: "file",
    mode: "open",
    path: "/md/system.lammpstrj",
    title: "system.lammpstrj",
    formatId: "lammpstrj",
  };

  test("delegates to the pairer instead of reading the coordinate bytes", async () => {
    const { deps, reads } = fakeFs({
      "/md/system.pdb": "ATOM\n",
      "/md/system.lammpstrj": "ITEM\n",
    });
    const payload = await payloadFromOpenRequest(
      request,
      async () => {
        throw new Error("must not read the coordinate file on its own");
      },
      undefined,
      (path, signal) => pairTrajectoryPayload(path, {}, deps, signal),
    );
    expect(payload.kind).toBe("trajectory");
    expect(payload.title).toBe("system.lammpstrj");
    // The pairer reads the two paired files itself; `readFile` (which throws
    // above) is never consulted for the coordinate file alone.
    expect(reads.sort()).toEqual(["/md/system.lammpstrj", "/md/system.pdb"]);
  });

  test("explains the missing capability when no pairer is available", async () => {
    await expect(
      payloadFromOpenRequest(request, async () => ({ bytes: text("ITEM\n"), gzip: false })),
    ).rejects.toThrow(/needs a topology sibling .* this host cannot list directories/);
  });
});
