import assert from "node:assert/strict";
import { mock } from "bun:test";
import { createElement, useEffect } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { StudioLike, StudioObjectSummary } from "../../src/client/load";

// React 19 reads the act environment from the global object (React 18's test
// renderer set it for you). Without it every `act()` logs "The current testing
// environment is not configured to support act(...)" to stderr, which
// `tests/viewer.test.ts` treats as a failure.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let theme = "dark";
const objects: StudioObjectSummary[] = [];
let downloads = 0;
let directLoads = 0;
let studioLocale: string | undefined;
let studioOnLocaleChange: ((locale: string) => void) | undefined;
const studio: StudioLike = {
  loadStructure: async (options) => {
    objects.push({ id: `direct-${++directLoads}`, label: options.label, kind: "structure" });
  },
  loadVolume: async () => {},
  getSnapshot: () => ({ objects }),
  remove: async (id) => {
    const index = objects.findIndex((object) => object.id === id);
    if (index >= 0) objects.splice(index, 1);
  },
  loadPdb: async (id) => {
    objects.push({ id: `download-${++downloads}`, label: id, kind: "structure" });
  },
};

// Run in a child process so these rendering boundaries cannot replace modules
// used by the built-artifact/registration tests in the parent Bun test process.
mock.module("@molstudio/react", () => ({
  Studio: ({
    onReady,
    locale,
    onLocaleChange,
  }: {
    onReady: (studio: StudioLike) => void;
    locale?: string;
    onLocaleChange?: (locale: string) => void;
  }) => {
    studioLocale = locale;
    studioOnLocaleChange = onLocaleChange;
    useEffect(() => { onReady(studio); }, [onReady]);
    return createElement("div", { "data-test-stage": true });
  },
}));
mock.module("../../src/client/use-theme", () => ({ useViewerTheme: () => theme }));
const { StructureTabView } = await import("../../src/client/file-view");

let renderer!: ReactTestRenderer;
async function flush() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}
function status() {
  return renderer.root.findByProps({ "data-dsh-bioviewer-root": "" }).props["data-dsh-bioviewer-status"];
}
try {
  await act(async () => { renderer = create(createElement(StructureTabView, { path: "pdb:1CBS" })); });
  for (let i = 0; i < 100 && status() !== "ready"; i++) await flush();
  assert.equal(status(), "ready");
  assert.equal(downloads, 1);
  assert.ok(studioLocale === "en" || studioLocale === "zh-CN", "Studio receives a MolStudio catalog locale");
  assert.equal(typeof studioOnLocaleChange, "function", "Studio receives onLocaleChange so the language menu appears");
  const originalObject = objects[0];
  theme = "light";
  await act(async () => { renderer.update(createElement(StructureTabView, { path: "pdb:1CBS" })); });
  await flush();
  assert.equal(status(), "ready", "a theme-only render must not restart loading");
  assert.equal(downloads, 1, "a theme-only render must not redownload the entry");
  assert.equal(objects.length, 1);
  assert.equal(objects[0], originalObject, "theme changes preserve the loaded object and its display state");

  await act(async () => { renderer.update(createElement(StructureTabView, { path: "pdb:2XYZ" })); });
  for (let i = 0; i < 100 && status() !== "ready"; i++) await flush();
  assert.equal(status(), "ready");
  assert.equal(downloads, 2, "an actual accession change still loads");
  assert.equal(objects.at(-1)?.label, "2XYZ");

  await act(async () => {
    await studio.loadStructure({ data: "END\n", label: "2XYZ", format: "pdb" });
    await studio.loadStructure({ data: "END\n", label: "2XYZ", format: "pdb" });
  });
  assert.equal(
    objects.filter((object) => object.label === "2XYZ" && object.kind === "structure").length,
    1,
    "the mounted viewer guards Studio's direct loadStructure (the built-in file picker path)",
  );
} finally {
  if (renderer) await act(async () => { renderer.unmount(); });
}
