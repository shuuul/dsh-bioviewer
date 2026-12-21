/**
 * MolStudio's WebAssembly engines, wired for the DSH shell.
 *
 * `@molstudio/core` 0.4 ships five wasm kernels and each is loaded lazily, per
 * feature:
 *
 * - **surface** (0.1.6+): marching-cubes isosurfaces for volumes, replacing
 *   Mol*'s parsed isosurface. 0.3 also routes structure superposition
 *   (US-align) through the same module, and 0.4 adds region variants
 *   (`mc_mesh_region`/`mc_lines_region`).
 * - **metrics** (0.2+): validation scores — Q-score, map-model CC, DockQ,
 *   half-map FSC, pLDDT/prediction metrics.
 * - **trajectory** (0.3+): decodes MD coordinate formats (XTC/TRR/DCD/NC/…).
 * - **flashvesper** (renamed from vesper in 0.4): FlashVESPER fitting of a
 *   structure or map into a density map, with a WebGPU path and a CPU pool.
 * - **crystallography** (0.4): MTZ and structure-factor CIF reflection parsing
 *   and mixed-radix 3D FFT synthesis of 2Fo-Fc / Fo-Fc maps.
 *
 * The packaged defaults cannot work here. Every engine resolves its module with
 * `new URL("../assets/molstudio-*.wasm", import.meta.url)` and its worker with
 * `new Worker(new URL("./*-worker.js", import.meta.url), { type: "module" })`.
 * Our client half is one classic script served from `/plugins/<id>/client.js`
 * with no sibling asset route, and Bun rewrites `import.meta.url` to the *build
 * machine's* absolute `file://` path, so every default points at a file that
 * does not exist in the browser: the worker silently falls back to the main
 * thread and the wasm `fetch` fails, leaving the feature broken with no visible
 * error. All five are therefore embedded by `scripts/sync-molstudio-assets.ts`
 * (see `./generated/molstudio-assets.ts`) and handed over explicitly.
 *
 * Wiring all five is not optional polish: `<Studio>` exposes the engines
 * from its toolbar, and it enables those controls from the scene alone — one
 * structure turns on Metrics, one structure plus one volume turns on Fit map
 * (the exact shape `bio_add` produces). An unwired engine would mean a button
 * that is enabled and always fails.
 *
 * Each worker is created once per page from a blob URL that is reused, while the
 * worker instance itself is per engine session (the volume/metrics/trajectory
 * layers create and dispose them as objects come and go).
 */
import type { MolStudioOptions } from "@molstudio/core";
import { MOLSTUDIO_ENGINES, type MolStudioEngineAsset } from "./generated/molstudio-assets";

/** The engine fetches its module from this string, so a data URL avoids a route. */
const WASM_DATA_URL_PREFIX = "data:application/wasm;base64,";

function wasmDataUrl(engine: MolStudioEngineAsset): string {
  return `${WASM_DATA_URL_PREFIX}${engine.wasmBase64}`;
}

/**
 * A `makeWorker` for one engine's embedded script.
 *
 * Throwing is deliberate — every engine's `tryCreateWorker` catches it, returns
 * `null` and falls through to its main-thread wasm path. Hosts that block blob
 * workers (or workers at all) therefore degrade to wasm-in-page instead of
 * disabling the engine. The script is a classic worker: it is bundled from the
 * package's `dist/compute/*-worker.js` as an IIFE so its imports are already
 * inlined, and a module worker would fail to resolve them from a blob URL.
 */
function workerFactory(source: string): () => Worker {
  let scriptUrl: string | undefined;
  return (): Worker => {
    if (typeof Worker === "undefined" || typeof Blob === "undefined") {
      throw new Error("dsh-bioviewer: this host has no Worker or Blob constructor");
    }
    scriptUrl ??= URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    return new Worker(scriptUrl);
  };
}

/** Self-contained wasm data URLs: no host route, no plugin asset directory. */
export const SURFACE_WASM_URL = wasmDataUrl(MOLSTUDIO_ENGINES.surface);
export const METRICS_WASM_URL = wasmDataUrl(MOLSTUDIO_ENGINES.metrics);
export const TRAJECTORY_WASM_URL = wasmDataUrl(MOLSTUDIO_ENGINES.trajectory);
export const FLASHVESPER_WASM_URL = wasmDataUrl(MOLSTUDIO_ENGINES.flashvesper);
export const CRYSTALLOGRAPHY_WASM_URL = wasmDataUrl(MOLSTUDIO_ENGINES.crystallography);

/** Volume isosurface engine (also carries structure superposition). */
export const makeSurfaceWorker = workerFactory(MOLSTUDIO_ENGINES.surface.workerSource);
export const makeMetricsWorker = workerFactory(MOLSTUDIO_ENGINES.metrics.workerSource);
export const makeTrajectoryWorker = workerFactory(MOLSTUDIO_ENGINES.trajectory.workerSource);
export const makeFlashVesperWorker = workerFactory(MOLSTUDIO_ENGINES.flashvesper.workerSource);
export const makeCrystallographyWorker = workerFactory(MOLSTUDIO_ENGINES.crystallography.workerSource);

/**
 * FlashVESPER's CPU fallback runs on a *separate* pool of workers whose script
 * is not the GPU one; without `makeCpuWorker` it would use the module default
 * and fitting would fail whenever WebGPU is unavailable.
 *
 * The factory is built on first use, not at import time: a generated file that
 * lost this entry should degrade to "fitting unavailable", not throw while the
 * plugin is loading. The engine catches the throw and falls back.
 */
const FLASHVESPER_CPU_WORKER_SOURCE = MOLSTUDIO_ENGINES.flashvesper.cpuWorkerSource;
let cpuWorkerFactory: (() => Worker) | undefined;
export function makeFlashVesperCpuWorker(): Worker {
  if (FLASHVESPER_CPU_WORKER_SOURCE === undefined) {
    throw new Error(
      "dsh-bioviewer: the synced flashvesper assets have no CPU-pool worker; rerun `bun run sync:molstudio-assets`",
    );
  }
  cpuWorkerFactory ??= workerFactory(FLASHVESPER_CPU_WORKER_SOURCE);
  return cpuWorkerFactory();
}

/**
 * Creation options for every `<Studio>` this plugin renders.
 *
 * Only the wasm assets are set: the packaged `workerUrl`/`cpuWorkerUrl`
 * defaults are the broken `import.meta.url` paths, and `preferMainThread` stays
 * false so the worker tier is tried first (mesh building then does not block the
 * shell's UI thread).
 */
export const STUDIO_OPTIONS: MolStudioOptions = {
  surfaceEngine: {
    wasmUrl: SURFACE_WASM_URL,
    makeWorker: makeSurfaceWorker,
  },
  metricsEngine: {
    wasmUrl: METRICS_WASM_URL,
    makeWorker: makeMetricsWorker,
  },
  trajectoryEngine: {
    wasmUrl: TRAJECTORY_WASM_URL,
    makeWorker: makeTrajectoryWorker,
  },
  flashVesperEngine: {
    wasmUrl: FLASHVESPER_WASM_URL,
    makeWorker: makeFlashVesperWorker,
    makeCpuWorker: makeFlashVesperCpuWorker,
  },
  crystallographyEngine: {
    wasmUrl: CRYSTALLOGRAPHY_WASM_URL,
    makeWorker: makeCrystallographyWorker,
  },
};
