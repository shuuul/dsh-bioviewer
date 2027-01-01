/**
 * MolStudio's WebAssembly engines, wired for the DSH shell.
 *
 * MolStudio 0.8 ships seven wasm kernels (six in `@molstudio/core` plus
 * FlashVESPER extracted into `@molstudio/flashvesper`) and each is loaded
 * lazily, per feature:
 *
 * - **scene** (0.8+): the main-thread kernel behind the whole viewer — it owns
 *   the scene graph, snapshots, structure/volume/marker loading and every
 *   analysis input. It has no worker; its wasm is passed as
 *   `SceneStudioOptions.wasm`.
 *
 * - **surface** (0.1.6+): marching-cubes isosurfaces for volumes, replacing
 *   Mol*'s parsed isosurface. Also routes structure superposition (US-align)
 *   and region variants (`mc_mesh_region`/`mc_lines_region`) through the same module.
 * - **metrics** (0.2+): validation scores — Q-score, map-model CC, DockQ,
 *   half-map FSC, pLDDT/prediction metrics.
 * - **trajectory** (0.3+): decodes MD coordinate formats (XTC/TRR/DCD/NC/…).
 * - **flashvesper** (`@molstudio/flashvesper` in 0.6+): FlashVESPER fitting of a
 *   structure or map into a density map, with a WebGPU path and a CPU pool,
 *   wired through `MolStudioOptions.computeBackend`.
 * - **crystallography** (0.4+): MTZ and structure-factor CIF reflection parsing
 *   and mixed-radix 3D FFT synthesis of 2Fo-Fc / Fo-Fc maps.
 * - **daq** (0.6+): optional DAQ 3D ResNeXt-18 cryo-EM local validation with
 *   WebGPU or multi-worker WASM SIMD128 CPU inference (on-demand external weights).
 *
 * The packaged defaults cannot work here. Every engine resolves its module with
 * `new URL("…/assets/molstudio-*.wasm", import.meta.url)` and its worker with
 * `new Worker(new URL("./*-worker.js", import.meta.url), { type: "module" })`.
 * Our client half is one classic script served from `/plugins/<id>/client.js`
 * with no sibling asset route, and Bun rewrites `import.meta.url` to the *build
 * machine's* absolute `file://` path, so every default points at a file that
 * does not exist in the browser. All seven are therefore embedded by
 * `scripts/sync-molstudio-assets.ts` (see `./generated/molstudio-assets.ts`)
 * and handed over explicitly.
 *
 * Each worker is created once per page from a blob URL that is reused, while
 * the worker instance itself is per engine session. The shared FlashVESPER
 * `computeBackend` omits `dispose` so closing one viewer tab never tears down
 * the shared backend for sibling tabs in `<StudioWorkspace>`.
 */
import type { ComputeBackend, MolStudioOptions } from "@molstudio/core";
import { createFlashVesperBackend } from "@molstudio/flashvesper";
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
 * upstream `*-worker.js` as an IIFE so its imports are already inlined, and a
 * module worker would fail to resolve them from a blob URL.
 */
function workerFactory(source: string | undefined, engine: string): () => Worker {
  let scriptUrl: string | undefined;
  return (): Worker => {
    if (typeof Worker === "undefined" || typeof Blob === "undefined") {
      throw new Error("dsh-bioviewer: this host has no Worker or Blob constructor");
    }
    if (source === undefined) {
      throw new Error(`dsh-bioviewer: the synced ${engine} assets have no worker source; rerun \`bun run sync:molstudio-assets\``);
    }
    scriptUrl ??= URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    return new Worker(scriptUrl);
  };
}

/** Self-contained wasm data URLs: no host route, no plugin asset directory. */
export const SCENE_WASM_URL = wasmDataUrl(MOLSTUDIO_ENGINES.scene);
export const SURFACE_WASM_URL = wasmDataUrl(MOLSTUDIO_ENGINES.surface);
export const METRICS_WASM_URL = wasmDataUrl(MOLSTUDIO_ENGINES.metrics);
export const TRAJECTORY_WASM_URL = wasmDataUrl(MOLSTUDIO_ENGINES.trajectory);
export const FLASHVESPER_WASM_URL = wasmDataUrl(MOLSTUDIO_ENGINES.flashvesper);
export const CRYSTALLOGRAPHY_WASM_URL = wasmDataUrl(MOLSTUDIO_ENGINES.crystallography);
export const DAQ_WASM_URL = wasmDataUrl(MOLSTUDIO_ENGINES.daq);

/** Worker factories backed by embedded classic-worker blob URLs. */
export const makeSurfaceWorker = workerFactory(MOLSTUDIO_ENGINES.surface.workerSource, "surface");
export const makeMetricsWorker = workerFactory(MOLSTUDIO_ENGINES.metrics.workerSource, "metrics");
export const makeTrajectoryWorker = workerFactory(MOLSTUDIO_ENGINES.trajectory.workerSource, "trajectory");
export const makeFlashVesperWorker = workerFactory(MOLSTUDIO_ENGINES.flashvesper.workerSource, "flashvesper");
export const makeCrystallographyWorker = workerFactory(MOLSTUDIO_ENGINES.crystallography.workerSource, "crystallography");
export const makeDaqCpuWorker = workerFactory(MOLSTUDIO_ENGINES.daq.workerSource, "daq");

/**
 * FlashVESPER's CPU fallback runs on a *separate* pool of workers whose script
 * is not the GPU one; without `makeCpuWorker` it would use the module default
 * and fitting would fail whenever WebGPU is unavailable.
 */
const FLASHVESPER_CPU_WORKER_SOURCE = MOLSTUDIO_ENGINES.flashvesper.cpuWorkerSource;
let cpuWorkerFactory: (() => Worker) | undefined;
export function makeFlashVesperCpuWorker(): Worker {
  if (FLASHVESPER_CPU_WORKER_SOURCE === undefined) {
    throw new Error(
      "dsh-bioviewer: the synced flashvesper assets have no CPU-pool worker; rerun `bun run sync:molstudio-assets`",
    );
  }
  cpuWorkerFactory ??= workerFactory(FLASHVESPER_CPU_WORKER_SOURCE, "flashvesper-cpu");
  return cpuWorkerFactory();
}

/**
 * Shared FlashVESPER backend wired for `<Studio>` / `<StudioWorkspace>`.
 *
 * `MolStudio.dispose()` calls `computeBackend?.dispose?.()` when any single
 * viewer or workspace tab closes, so omitting `dispose` on this module-level
 * singleton keeps FlashVESPER alive across tabs and reopened viewers.
 */
const flashVesperBackend = createFlashVesperBackend({
  wasmUrl: FLASHVESPER_WASM_URL,
  makeWorker: makeFlashVesperWorker,
  makeCpuWorker: makeFlashVesperCpuWorker,
});

export const FLASHVESPER_BACKEND: ComputeBackend = {
  simulateMap: (request) => flashVesperBackend.simulateMap!(request),
  fitToMap: (input, options) => flashVesperBackend.fitToMap!(input, options),
};

/**
 * Creation options for every `<Studio>` this plugin renders.
 *
 * Only the wasm assets and worker factories are set: the packaged
 * `workerUrl`/`cpuWorkerUrl` defaults are the broken `import.meta.url` paths,
 * and `preferMainThread` stays unset so the worker tier is tried first.
 */
export const STUDIO_OPTIONS: MolStudioOptions = {
  // 0.8's scene kernel replaced the old MolStudio controller: without it the
  // first frame fails on the packaged `import.meta.url` wasm path.
  wasm: SCENE_WASM_URL,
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
  crystallographyEngine: {
    wasmUrl: CRYSTALLOGRAPHY_WASM_URL,
    makeWorker: makeCrystallographyWorker,
  },
  daqEngine: {
    wasmUrl: DAQ_WASM_URL,
    makeCpuWorker: makeDaqCpuWorker,
  },
  computeBackend: FLASHVESPER_BACKEND,
};
