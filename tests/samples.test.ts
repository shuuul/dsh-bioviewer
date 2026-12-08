import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCmmMarkerSets } from "../src/client/cmm";
import { detectBioFile } from "../src/shared/formats";

const dir = join(import.meta.dir, "..", "samples");

/**
 * The fixture set is deliberate: every route the viewer can take has one file
 * here, so "open a sample" is a manual end-to-end check with no downloads.
 * Pinning the names keeps the table in `samples/README.md` honest.
 */
const EXPECTED = {
  "0004_crop65.mrc": { kind: "volume", gzip: false },
  "1crn.pdb": { kind: "structure", gzip: false },
  "6GIQ_ba1.cif.gz": { kind: "structure", gzip: true },
  "ADP_ideal.sdf": { kind: "molecule", gzip: false },
  "blob_1_NDP_1_prompt.cmm": { kind: "markers", gzip: false },
  "multi_marker_sets.cmm": { kind: "markers", gzip: false },
} as const;

const names = readdirSync(dir)
  .filter((name) => name !== "README.md")
  .sort();

describe("samples", () => {
  test("holds exactly the documented fixture set", () => {
    expect(names).toEqual(Object.keys(EXPECTED).sort());
  });

  test("every sample routes to the kind its README row claims", () => {
    for (const name of names) {
      const expected = EXPECTED[name as keyof typeof EXPECTED];
      const detected = detectBioFile(name);
      expect(detected, name).toBeDefined();
      expect(detected?.format.kind, name).toBe(expected.kind);
      expect(detected?.gzip, name).toBe(expected.gzip);
      // The trailing `.gz` is stripped before the extension lookup, so the
      // compressed sample still resolves to mmCIF and reports gzip:true.
      expect(detected?.baseName, name).toBe(name.endsWith(".gz") ? name.slice(0, -3) : name);
      // Uppercase must not change the answer (paths come from a file system).
      expect(detectBioFile(name.toUpperCase())?.format.kind, name).toBe(expected.kind);
    }
  });

  test("1crn.pdb is a readable PDB with the expected atom count", () => {
    const text = readFileSync(join(dir, "1crn.pdb"), "utf8");
    expect(text.startsWith("HEADER")).toBe(true);
    expect(text.match(/^ATOM/gm)?.length).toBe(327);
  });

  test("6GIQ_ba1.cif.gz is real gzip around an mmCIF file", () => {
    const bytes = readFileSync(join(dir, "6GIQ_ba1.cif.gz"));
    expect(bytes[0]).toBe(0x1f);
    expect(bytes[1]).toBe(0x8b);
    const gunzipped = Bun.gunzipSync(bytes);
    expect(new TextDecoder().decode(gunzipped.slice(0, 5))).toBe("data_");
    expect(gunzipped.byteLength).toBeGreaterThan(4_000_000);
  });

  test("0004_crop65.mrc is a 65³ float32 volume sitting where its header says", () => {
    const bytes = readFileSync(join(dir, "0004_crop65.mrc"));
    const header = new DataView(bytes.buffer, bytes.byteOffset, 1024);
    expect([header.getInt32(0, true), header.getInt32(4, true), header.getInt32(8, true)]).toEqual([65, 65, 65]);
    expect(header.getInt32(12, true)).toBe(2); // mode 2 = float32
    expect([header.getFloat32(40, true), header.getFloat32(44, true), header.getFloat32(48, true)]).toEqual([
      130, 130, 130,
    ]);
    expect([header.getFloat32(196, true), header.getFloat32(200, true), header.getFloat32(204, true)]).toEqual([
      128, 136, 136,
    ]);
    // 1024-byte header plus 65³ float32 voxels, and nothing else.
    expect(bytes.byteLength).toBe(1024 + 65 ** 3 * 4);
    const voxels = new Float32Array(bytes.buffer.slice(bytes.byteOffset + 1024));
    expect(Math.min(...voxels)).toBe(0);
    expect(Math.max(...voxels)).toBe(1);
    // A crop of empty space would render nothing; the fixture must hold density.
    expect(voxels.some((value) => value > 0.5)).toBe(true);
  });

  test("the marker samples parse into the sets their names promise", () => {
    const single = parseCmmMarkerSets(readFileSync(join(dir, "blob_1_NDP_1_prompt.cmm"), "utf8"), "blob.cmm");
    expect(single).toHaveLength(1);
    expect(single[0].markers).toHaveLength(1);
    expect(single[0].links).toHaveLength(0);

    const multi = parseCmmMarkerSets(readFileSync(join(dir, "multi_marker_sets.cmm"), "utf8"), "multi.cmm");
    expect(multi).toHaveLength(2);
    expect(multi.map((set) => set.markers.length)).toEqual([3, 2]);
    expect(multi.map((set) => set.links.length)).toEqual([2, 1]);
    expect(multi[0].label).toContain("pocket A");
    expect(multi[1].label).toContain("pocket B");
  });
});
