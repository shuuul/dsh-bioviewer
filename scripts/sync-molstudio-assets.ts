#!/usr/bin/env bun
/**
 * Regenerates `src/client/generated/molstudio-assets.ts` from the installed
 * `@molstudio/core` and `@molstudio/flashvesper`.
 *
 * Why this exists: MolStudio 0.8 ships seven WebAssembly kernels — six inside
 * `@molstudio/core` (surface, metrics, trajectory, crystallography, DAQ, and
 * the scene engine that reads structures/volumes/markers for the whole viewer)
 * plus FlashVESPER extracted into `@molstudio/flashvesper` — and each resolves
 * its wasm module and (except the scene kernel) its worker(s) from
 * `import.meta.url`:
 *
 * - `@molstudio/core/dist/compute/{wasm-core,metrics-wasm,trajectory-wasm,crystallography-wasm,daq-wasm}.js`:
 *   `new URL("../assets/molstudio-*.wasm", import.meta.url)`
 * - `@molstudio/flashvesper/dist/flashvesper-wasm.js`:
 *   `new URL("./assets/molstudio-flashvesper.wasm", import.meta.url)`
 * - `*-engine.js`: `new Worker(new URL("./*-worker.js", import.meta.url), { type: "module" })`
 *
 * Our client half is a single classic script served from
 * `/plugins/<id>/client.js` with no sibling asset route, and Bun rewrites
 * `import.meta.url` to the *build machine's* `file://` path, so every default
 * fails in the shell: the workers silently fall back to the main thread, the
 * wasm `fetch` fails, and the feature that needed the engine degrades with no
 * visible error. Embedding each wasm as a base64 data URL and each worker as a
 * blob-URL source keeps the plugin self-contained: nothing is fetched from the
 * host at runtime.
 *
 * The assets are pinned to the installed packages; the generated module records
 * their digests and `tests/wasm-asset.test.ts` fails when a package moves
 * without this script being re-run.
 *
 * Usage: `bun run sync:molstudio-assets`
 */
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { INERT_MODULE_URL } from "./inert-module-url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const outputFile = join(repoRoot, "src/client/generated/molstudio-assets.ts");

/** Resolves a package's root directory from its main entry point (`dist/index.js`). */
function packageRoot(pkgName: string): string {
  const entry = Bun.resolveSync(pkgName, repoRoot);
  return dirname(dirname(entry));
}

function sha256(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

type EnginePackage = "core" | "flashvesper";

/** One engine: its package, wasm module, and (usually) the worker sources that drive it. */
interface EngineSpec {
  /** Key in the generated `MOLSTUDIO_ENGINES` object. */
  readonly key: string;
  /** Source package (`@molstudio/core` or `@molstudio/flashvesper`). */
  readonly pkg: EnginePackage;
  /** Directory under the package root containing worker & wasm-client scripts. */
  readonly scriptDir: string;
  /** Wasm module under `dist/assets`. */
  readonly wasm: string;
  /**
   * Worker entry under `scriptDir`; imported modules are bundled into it.
   * Omitted for the scene kernel, which runs on the main thread only.
   */
  readonly worker?: string;
  /** The module the worker imports, hashed so a stale bundle is detectable. */
  readonly module?: string;
  /** Additional worker scripts (FlashVESPER's CPU pool has one of its own). */
  readonly extraWorkers?: readonly { readonly key: string; readonly worker: string; readonly module: string }[];
}

const ENGINES: readonly EngineSpec[] = [
  {
    key: "surface",
    pkg: "core",
    scriptDir: "dist/compute",
    wasm: "molstudio-wasm-engine.wasm",
    worker: "worker.js",
    module: "wasm-core.js",
  },
  {
    key: "metrics",
    pkg: "core",
    scriptDir: "dist/compute",
    wasm: "molstudio-metrics.wasm",
    worker: "metrics-worker.js",
    module: "metrics-wasm.js",
  },
  {
    key: "trajectory",
    pkg: "core",
    scriptDir: "dist/compute",
    wasm: "molstudio-trajectory.wasm",
    worker: "trajectory-worker.js",
    module: "trajectory-wasm.js",
  },
  {
    key: "flashvesper",
    pkg: "flashvesper",
    scriptDir: "dist",
    wasm: "molstudio-flashvesper.wasm",
    worker: "flashvesper-worker.js",
    module: "flashvesper-wasm.js",
    extraWorkers: [{ key: "cpuWorker", worker: "flashvesper-cpu-worker.js", module: "flashvesper-wasm.js" }],
  },
  {
    key: "crystallography",
    pkg: "core",
    scriptDir: "dist/compute",
    wasm: "molstudio-crystallography.wasm",
    worker: "crystallography-worker.js",
    module: "crystallography-wasm.js",
  },
  {
    key: "daq",
    pkg: "core",
    scriptDir: "dist/compute",
    wasm: "molstudio-daq.wasm",
    worker: "daq-cpu-worker.js",
    module: "daq-wasm.js",
  },
  {
    // 0.8 moved every viewer operation onto this main-thread kernel. There is
    // no worker tier: `SceneWasm.create(wasm)` loads the module directly and
    // its default URL is the same broken `import.meta.url` path, so it is
    // embedded and passed as `SceneStudioOptions.wasm`.
    key: "scene",
    pkg: "core",
    scriptDir: "dist/compute",
    wasm: "molstudio-scene.wasm",
  },
];

/**
 * Bundles one worker entry as a classic script.
 *
 * A worker runs from a blob URL in the page, so a module worker would need its
 * `./*-wasm.js` import resolved; the IIFE form inlines it. `import.meta` is a
 * syntax error in a classic script, and Bun only folds it away for some of the
 * upstream workers, so it is rewritten to the same inert URL the client bundle
 * defines. Those defaults are dead code either way: every engine is handed its
 * wasm explicitly.
 */
async function bundleWorker(entry: string): Promise<string> {
  const result = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "iife",
    minify: true,
    sourcemap: "none",
  });
  const output = result.outputs[0];
  if (!result.success || output === undefined) {
    throw new Error(`could not bundle ${entry}: ${result.logs.join("\n")}`);
  }
  const source = (await output.text()).replaceAll("import.meta.url", JSON.stringify(INERT_MODULE_URL));
  if (source.includes("import.meta")) {
    throw new Error(`${entry} still references import.meta after bundling; a classic worker cannot parse it`);
  }
  // `new Function` only compiles: a syntax error here would reach the browser as
  // an opaque worker `onerror` instead of a build failure.
  new Function(source);
  return source;
}

const roots: Record<EnginePackage, string> = {
  core: packageRoot("@molstudio/core"),
  flashvesper: packageRoot("@molstudio/flashvesper"),
};
const [coreManifest, flashvesperManifest] = await Promise.all([
  readFile(join(roots.core, "package.json"), "utf8").then((s) => JSON.parse(s) as { version: string }),
  readFile(join(roots.flashvesper, "package.json"), "utf8").then((s) => JSON.parse(s) as { version: string }),
]);

interface GeneratedEngine {
  key: string;
  wasmRel: string;
  wasmBytes: Buffer;
  workerRel?: string;
  moduleRel?: string;
  workerBytes?: Buffer;
  workerSource?: string;
  moduleSource?: Uint8Array;
  extraWorkers: {
    key: string;
    workerRel: string;
    moduleRel: string;
    workerBytes: Buffer;
    workerSource: string;
    moduleSource: Uint8Array;
  }[];
}

const generated: GeneratedEngine[] = [];
for (const spec of ENGINES) {
  const pkgRoot = roots[spec.pkg];
  const wasmPath = join(pkgRoot, "dist/assets", spec.wasm);
  const workerPath = spec.worker === undefined ? undefined : join(pkgRoot, spec.scriptDir, spec.worker);
  const modulePath = spec.module === undefined ? undefined : join(pkgRoot, spec.scriptDir, spec.module);
  const [wasmBytes, moduleSource, workerBytes, workerSource] =
    workerPath === undefined || modulePath === undefined
      ? [await readFile(wasmPath), undefined, undefined, undefined]
      : await Promise.all([
          readFile(wasmPath),
          readFile(modulePath),
          readFile(workerPath),
          bundleWorker(workerPath),
        ]);
  const extraWorkers = await Promise.all(
    (spec.extraWorkers ?? []).map(async (extra) => {
      const extraPath = join(pkgRoot, spec.scriptDir, extra.worker);
      const extraModulePath = join(pkgRoot, spec.scriptDir, extra.module);
      const [extraBytes, extraModule] = await Promise.all([readFile(extraPath), readFile(extraModulePath)]);
      return {
        key: extra.key,
        workerRel: relative(repoRoot, extraPath),
        moduleRel: relative(repoRoot, extraModulePath),
        workerBytes: extraBytes,
        workerSource: await bundleWorker(extraPath),
        moduleSource: extraModule,
      };
    }),
  );
  generated.push({
    key: spec.key,
    wasmRel: relative(repoRoot, wasmPath),
    wasmBytes,
    ...(workerPath === undefined || modulePath === undefined || workerBytes === undefined || workerSource === undefined || moduleSource === undefined
      ? {}
      : {
          workerRel: relative(repoRoot, workerPath),
          moduleRel: relative(repoRoot, modulePath),
          workerBytes,
          workerSource,
          moduleSource,
        }),
    extraWorkers,
  });
}

/** One engine's embedded assets, as an emitted TS object literal. */
function emitEngine(engine: GeneratedEngine): string {
  const entries = [
    `    wasmBytes: ${engine.wasmBytes.byteLength}`,
    `    wasmSha256: ${JSON.stringify(sha256(engine.wasmBytes))}`,
    `    wasmBase64: ${JSON.stringify(engine.wasmBytes.toString("base64"))}`,
  ];
  if (
    engine.moduleSource !== undefined &&
    engine.workerBytes !== undefined &&
    engine.workerSource !== undefined
  ) {
    entries.push(
      `    moduleSha256: ${JSON.stringify(sha256(engine.moduleSource))}`,
      `    workerSha256: ${JSON.stringify(sha256(engine.workerBytes))}`,
      `    workerSource: ${JSON.stringify(engine.workerSource)}`,
    );
  }
  for (const extra of engine.extraWorkers) {
    entries.push(
      `    ${extra.key}Source: ${JSON.stringify(extra.workerSource)}`,
      `    ${extra.key}Sha256: ${JSON.stringify(sha256(extra.workerBytes))}`,
      `    ${extra.key}ModuleSha256: ${JSON.stringify(sha256(extra.moduleSource))}`,
    );
  }
  return `${JSON.stringify(engine.key)}: {\n${entries.join(",\n")}\n  }`;
}

const sourceHeader = generated
  .map((engine) => {
    const extras = engine.extraWorkers
      .map((extra) => ` *         ${extra.workerRel} + ${extra.moduleRel} (${extra.key})`)
      .join("\n");
    return engine.workerRel === undefined || engine.moduleRel === undefined
      ? ` * ${engine.key.padEnd(15)} ${engine.wasmRel} (${engine.wasmBytes.byteLength} bytes; main-thread only)`
      : ` * ${engine.key.padEnd(15)} ${engine.wasmRel} (${engine.wasmBytes.byteLength} bytes)\n` +
          ` *                 ${engine.workerRel} + ${engine.moduleRel}${extras === "" ? "" : `\n${extras}`}`;
  })
  .join("\n");

const output = `/**
 * Generated by \`bun run sync:molstudio-assets\` — do not edit by hand.
 *
 * Ships MolStudio's WebAssembly engines inside this plugin's single
 * classic-script client bundle, because the packaged defaults resolve their
 * wasm/worker URLs from \`import.meta.url\` and the DSH shell serves no sibling
 * assets (see the sync script's header and AGENTS.md).
 *
 * Source: @molstudio/core@${coreManifest.version}, @molstudio/flashvesper@${flashvesperManifest.version}
${sourceHeader}
 */

/** Installed \`@molstudio/core\` version these assets were extracted from. */
export const MOLSTUDIO_CORE_VERSION = ${JSON.stringify(coreManifest.version)};

/** Installed \`@molstudio/flashvesper\` version these assets were extracted from. */
export const MOLSTUDIO_FLASHVESPER_VERSION = ${JSON.stringify(flashvesperManifest.version)};

/** One embedded engine: wasm module plus the worker source(s) that drive it. */
export interface MolStudioEngineAsset {
  /** Size of the wasm module, for docs and anti-drift assertions. */
  readonly wasmBytes: number;
  /** sha256 of the wasm module, so a package bump cannot ride along unnoticed. */
  readonly wasmSha256: string;
  /** The wasm module as a base64 payload (the \`data:\` URL prefix is added at use). */
  readonly wasmBase64: string;
  /** sha256 of the module the worker imports when the worker bundle was built. */
  readonly moduleSha256?: string;
  /** sha256 of the upstream worker entry file, so a bump cannot ride along unnoticed. */
  readonly workerSha256?: string;
  /** Classic-worker source for the engine's worker tier. */
  readonly workerSource?: string;
  /** FlashVESPER's CPU-pool worker; absent on the other engines. */
  readonly cpuWorkerSource?: string;
  readonly cpuWorkerSha256?: string;
  readonly cpuWorkerModuleSha256?: string;
}

/**
 * Every engine the plugin must wire into \`<Studio>\` (see \`src/client/engines.ts\`).
 *
 * The type is explicit on purpose: an inferred literal would embed every base64
 * payload in the emitted .d.ts, and tsc refuses to serialize a node that large
 * (TS7056).
 */
export const MOLSTUDIO_ENGINES: Readonly<Record<string, MolStudioEngineAsset>> = {
  ${generated.map(emitEngine).join(",\n  ")}
};
`;

await writeFile(outputFile, output);
const summary = generated
  .map((engine) => `${engine.key} ${engine.wasmBytes.byteLength} B`)
  .join(", ");
console.log(
  `wrote ${relative(repoRoot, outputFile)}: @molstudio/core@${coreManifest.version}, @molstudio/flashvesper@${flashvesperManifest.version}, ${summary}`,
);
