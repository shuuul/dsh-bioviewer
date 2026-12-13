import { expect, test } from "bun:test";
import { join } from "node:path";

/**
 * `react-test-renderer` 19 prints a one-line deprecation notice from `create()`
 * on every call. The assertion below is the net for React *warnings* in the
 * fixture's child process, so that known line is removed here rather than
 * loosening the check to "no interesting output".
 */
const rendererDeprecation = "react-test-renderer is deprecated.";
function stderrWithoutRendererNotice(raw: string): string {
  return raw
    .split("\n")
    .filter((line) => !line.startsWith(rendererDeprecation))
    .join("\n");
}

test("database theme changes preserve the loaded structure; accession changes load a new one", () => {
  const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "fixtures/viewer-lifecycle.tsx")], {
    timeout: 5000,
  });
  expect(stderrWithoutRendererNotice(result.stderr.toString())).toBe("");
  expect(result.exitCode).toBe(0);
}, 6000);

test("a failed MolStudio creation shows an error card whose retry remounts and loads", () => {
  const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "fixtures/viewer-studio-error.tsx")], {
    timeout: 5000,
  });
  expect(stderrWithoutRendererNotice(result.stderr.toString())).toBe("");
  expect(result.exitCode).toBe(0);
}, 6000);
