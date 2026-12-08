/**
 * The tab mark is generated, so it can silently drift from the checked-in
 * artwork. Plugin Manager draws the manifest icon, while the sidebar draws this
 * data URL; if the two disagree, the plugin looks like two different products.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MARK_DATA_URL } from "../src/client/generated/mark";

const root = join(import.meta.dir, "..");
const source = readFileSync(join(root, "resources/img/icon-tab.svg"));

describe("tab mark", () => {
  test("is the checked-in SVG, byte for byte", () => {
    expect(MARK_DATA_URL).toBe(`data:image/svg+xml;base64,${source.toString("base64")}`);
  });

  test("stays small enough for a 16 px slot", () => {
    // A tab draws the mark at 16-24 px; anything near the manifest's 256 KiB
    // budget would be shipped in the client bundle for no benefit.
    expect(source.byteLength).toBeLessThan(16 * 1024);
  });

  test("is self-contained vector geometry", () => {
    const svg = source.toString("utf8");
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain('viewBox="0 0 1024 1024"');
    // Plugin artwork rules: no scripts, no external references, no <image>.
    for (const banned of ["<script", "href=\"http", "<image", "xlink:href=\"http", "@import"]) {
      expect(svg).not.toContain(banned);
    }
  });
});
