/**
 * The wasm engines are embedded in this plugin's client bundle, so their bytes
 * are a *copy* of the installed `@molstudio/core` and `@molstudio/flashvesper`
 * — and a copy can go stale. `bun run sync:molstudio-assets` regenerates
 * `src/client/generated/molstudio-assets.ts`; this file fails the gate when a
 * dependency bump lands without it, and proves each embedded module is a real
 * engine rather than a truncated asset.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SceneStudio } from "@molstudio/core";

import {
  MOLSTUDIO_CORE_VERSION,
  MOLSTUDIO_ENGINES,
  MOLSTUDIO_FLASHVESPER_VERSION,
} from "../src/client/generated/molstudio-assets";
import {
  CRYSTALLOGRAPHY_WASM_URL,
  DAQ_WASM_URL,
  FLASHVESPER_BACKEND,
  FLASHVESPER_WASM_URL,
  METRICS_WASM_URL,
  SCENE_WASM_URL,
  STUDIO_OPTIONS,
  SURFACE_WASM_URL,
  TRAJECTORY_WASM_URL,
  makeCrystallographyWorker,
  makeDaqCpuWorker,
  makeFlashVesperCpuWorker,
  makeFlashVesperWorker,
  makeMetricsWorker,
  makeSurfaceWorker,
  makeTrajectoryWorker,
} from "../src/client/engines";

const root = join(import.meta.dir, "..");
const coreDist = join(root, "node_modules/@molstudio/core/dist");
const flashvesperDist = join(root, "node_modules/@molstudio/flashvesper/dist");
const DATA_URL_PREFIX = "data:application/wasm;base64,";
const sha256 = (bytes: Uint8Array): string => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

const SYNC_HINT = "Rerun `bun run sync:molstudio-assets`; see scripts/sync-molstudio-assets.ts.";

/**
 * Upstream file names per engine. They are read from the installed packages, so
 * a rename upstream fails this file instead of silently checking nothing.
 */
const ENGINE_FILES = {
  scene: {
    dist: coreDist,
    scriptSubdir: "compute",
    wasm: "molstudio-scene.wasm",
  },
  surface: {
    dist: coreDist,
    scriptSubdir: "compute",
    wasm: "molstudio-wasm-engine.wasm",
    worker: "worker.js",
    module: "wasm-core.js",
  },
  metrics: {
    dist: coreDist,
    scriptSubdir: "compute",
    wasm: "molstudio-metrics.wasm",
    worker: "metrics-worker.js",
    module: "metrics-wasm.js",
  },
  trajectory: {
    dist: coreDist,
    scriptSubdir: "compute",
    wasm: "molstudio-trajectory.wasm",
    worker: "trajectory-worker.js",
    module: "trajectory-wasm.js",
  },
  flashvesper: {
    dist: flashvesperDist,
    scriptSubdir: "",
    wasm: "molstudio-flashvesper.wasm",
    worker: "flashvesper-worker.js",
    module: "flashvesper-wasm.js",
  },
  crystallography: {
    dist: coreDist,
    scriptSubdir: "compute",
    wasm: "molstudio-crystallography.wasm",
    worker: "crystallography-worker.js",
    module: "crystallography-wasm.js",
  },
  daq: {
    dist: coreDist,
    scriptSubdir: "compute",
    wasm: "molstudio-daq.wasm",
    worker: "daq-cpu-worker.js",
    module: "daq-wasm.js",
  },
} as const;

/**
 * A few ABI exports per engine. The surface module also carries the US-align
 * (`sp_*`/`us_*`) kernels, which is why superposition needs no second wasm.
 */
const ENGINE_ABI = {
  scene: ["ms_abi_version", "scene_context_create", "ms_scene_create", "ms_scene_load_structure", "ms_scene_snapshot_json"],
  surface: [
    "grid_begin",
    "grid_commit",
    "grid_ptr",
    "grid_len",
    "mc_mesh",
    "mc_lines",
    "mc_mesh_region",
    "mc_lines_region",
    "reset",
    "mesh_vertices",
    "mesh_indices",
    "ds_dims",
    "ds_data",
    "ds_from_staging",
    "ds_run",
    "sp_run_tm_align",
    "us_run_pair",
  ],
  metrics: ["metrics_abi_version", "metrics_cryoem_eval", "metrics_compare_eval", "metrics_out_json_ptr"],
  trajectory: ["tj_abi_version", "tj_open", "tj_decode_frame", "tj_analyze_cpu", "tj_wgsl_shader"],
  flashvesper: [
    "flashvesper_abi_version",
    "flashvesper_fit_prepare",
    "flashvesper_sim_run",
    "flashvesper_wgsl_len",
  ],
  crystallography: [
    "cryst_abi_version",
    "cryst_mtz_parse",
    "cryst_mtz_compute_map",
    "cryst_refl_compute_map",
    "cryst_map_data_ptr",
  ],
  daq: [
    "daq_abi_version",
    "daq_load_weights",
    "daq_prepare_volume",
    "daq_infer_cpu",
    "daq_wgsl_shader",
  ],
} as const;

describe("embedded MolStudio engine assets", () => {
  test("the copies match the installed @molstudio/core and @molstudio/flashvesper (rerun sync on a bump)", () => {
    const corePkg = JSON.parse(readFileSync(join(root, "node_modules/@molstudio/core/package.json"), "utf8")) as {
      version: string;
    };
    const fvPkg = JSON.parse(
      readFileSync(join(root, "node_modules/@molstudio/flashvesper/package.json"), "utf8"),
    ) as { version: string };
    expect(corePkg.version, SYNC_HINT).toBe(MOLSTUDIO_CORE_VERSION);
    expect(fvPkg.version, SYNC_HINT).toBe(MOLSTUDIO_FLASHVESPER_VERSION);
    expect(Object.keys(MOLSTUDIO_ENGINES).sort()).toEqual([
      "crystallography",
      "daq",
      "flashvesper",
      "metrics",
      "scene",
      "surface",
      "trajectory",
    ]);

    for (const [key, asset] of Object.entries(MOLSTUDIO_ENGINES)) {
      const files = ENGINE_FILES[key as keyof typeof ENGINE_FILES] as {
        dist: string;
        scriptSubdir: string;
        wasm: string;
        worker?: string;
        module?: string;
      };
      const installedWasm = readFileSync(join(files.dist, "assets", files.wasm));
      expect(installedWasm.byteLength, SYNC_HINT).toBe(asset.wasmBytes);
      expect(sha256(installedWasm), SYNC_HINT).toBe(asset.wasmSha256);
      if (files.worker === undefined || files.module === undefined) {
        // The scene kernel is main-thread only: no worker sources to drift.
        expect(asset.workerSource, key).toBeUndefined();
        expect(asset.workerSha256, key).toBeUndefined();
        expect(asset.moduleSha256, key).toBeUndefined();
        console.log(`[wasm] ${key}: ${asset.wasmBytes} B module, main-thread only`);
        continue;
      }
      expect(sha256(readFileSync(join(files.dist, files.scriptSubdir, files.worker))), SYNC_HINT).toBe(
        asset.workerSha256!,
      );
      expect(sha256(readFileSync(join(files.dist, files.scriptSubdir, files.module))), SYNC_HINT).toBe(
        asset.moduleSha256!,
      );
      console.log(`[wasm] ${key}: ${asset.wasmBytes} B module, ${asset.workerSource?.length} B worker source`);
    }

    // FlashVESPER's CPU fallback is a second worker with its own digest pair.
    const flashvesper = MOLSTUDIO_ENGINES.flashvesper;
    expect(flashvesper.cpuWorkerSource, SYNC_HINT).toBeDefined();
    expect(flashvesper.cpuWorkerSha256, SYNC_HINT).toBeDefined();
    expect(flashvesper.cpuWorkerModuleSha256, SYNC_HINT).toBeDefined();
    const cpuWorker = readFileSync(join(flashvesperDist, "flashvesper-cpu-worker.js"));
    expect(sha256(cpuWorker), SYNC_HINT).toBe(flashvesper.cpuWorkerSha256 as string);
    expect(sha256(readFileSync(join(flashvesperDist, "flashvesper-wasm.js"))), SYNC_HINT).toBe(
      flashvesper.cpuWorkerModuleSha256 as string,
    );
    expect((flashvesper.cpuWorkerSource as string).length).toBeGreaterThan(0);
    for (const key of ["scene", "surface", "metrics", "trajectory", "crystallography", "daq"] as const) {
      expect(MOLSTUDIO_ENGINES[key].cpuWorkerSource, key).toBeUndefined();
    }
  });

  test("every wasm URL is self-contained: a data URL that decodes to those bytes", () => {
    const urls = {
      scene: SCENE_WASM_URL,
      surface: SURFACE_WASM_URL,
      metrics: METRICS_WASM_URL,
      trajectory: TRAJECTORY_WASM_URL,
      flashvesper: FLASHVESPER_WASM_URL,
      crystallography: CRYSTALLOGRAPHY_WASM_URL,
      daq: DAQ_WASM_URL,
    } as const;
    for (const [key, url] of Object.entries(urls)) {
      expect(url.startsWith(DATA_URL_PREFIX), key).toBe(true);
      // Nothing to fetch from the host: no route, no `file://`, no relative path.
      expect(url, key).not.toMatch(/^(\/|https?:|file:)/);
      const encoded = url.slice(DATA_URL_PREFIX.length);
      const asset = MOLSTUDIO_ENGINES[key as keyof typeof MOLSTUDIO_ENGINES];
      expect(encoded, key).toBe(asset.wasmBase64);
      const bytes = Buffer.from(encoded, "base64");
      expect(sha256(bytes), key).toBe(asset.wasmSha256);
      // A wasm module starts with \0asm; a truncated or base64-of-text asset would not.
      expect(bytes.subarray(0, 4).toString("latin1"), key).toBe("\u0000asm");
    }
  });

  test("every embedded module instantiates and exposes its engine ABI", async () => {
    for (const [key, asset] of Object.entries(MOLSTUDIO_ENGINES)) {
      const bytes = Buffer.from(asset.wasmBase64, "base64");
      const { instance } = await WebAssembly.instantiate(bytes, {});
      const exports = instance.exports as Record<string, unknown>;
      const missing = ENGINE_ABI[key as keyof typeof ENGINE_ABI].filter((name) => typeof exports[name] !== "function");
      expect(missing, key).toEqual([]);
      expect(exports.memory instanceof WebAssembly.Memory, key).toBe(true);
    }
  });

  test("every worker source is a classic script (no module syntax, no import.meta)", () => {
    const workers = {
      surface: makeSurfaceWorker,
      metrics: makeMetricsWorker,
      trajectory: makeTrajectoryWorker,
      flashvesper: makeFlashVesperWorker,
      "flashvesper-cpu": makeFlashVesperCpuWorker,
      crystallography: makeCrystallographyWorker,
      "daq-cpu": makeDaqCpuWorker,
    } as const;
    const sources: Record<string, string> = {
      surface: MOLSTUDIO_ENGINES.surface.workerSource ?? "",
      metrics: MOLSTUDIO_ENGINES.metrics.workerSource ?? "",
      trajectory: MOLSTUDIO_ENGINES.trajectory.workerSource ?? "",
      flashvesper: MOLSTUDIO_ENGINES.flashvesper.workerSource ?? "",
      "flashvesper-cpu": MOLSTUDIO_ENGINES.flashvesper.cpuWorkerSource ?? "",
      crystallography: MOLSTUDIO_ENGINES.crystallography.workerSource ?? "",
      "daq-cpu": MOLSTUDIO_ENGINES.daq.workerSource ?? "",
    };
    for (const [key, source] of Object.entries(sources)) {
      // The worker runs from a blob URL as a classic script: module syntax or an
      // `import.meta` reference would fail in the worker before it can post `ready`.
      expect(() => new Function(source), key).not.toThrow();
      expect(source.includes("import.meta"), key).toBe(false);
      expect(source.includes(".onmessage"), key).toBe(true);
      expect(key in workers).toBe(true);
    }
  });

  test("the worker tier's scripts speak their protocols", () => {
    for (const marker of ["self.onmessage", '"init"', '"mesh"', '"lines"', '"ready"']) {
      expect(MOLSTUDIO_ENGINES.surface.workerSource ?? "").toContain(marker);
    }
    // Keep the downsample protocol markers so a stale worker from an older
    // package is still caught, even though open no longer requires it.
    for (const marker of ['"downsample"', '"downsampled"']) {
      expect(MOLSTUDIO_ENGINES.surface.workerSource ?? "").toContain(marker);
    }
    // The analysis workers answer the same request/reply shape.
    for (const engine of ["metrics", "trajectory", "flashvesper", "crystallography"] as const) {
      for (const marker of ['"init"', '"ready"', "self.onmessage"]) {
        expect(MOLSTUDIO_ENGINES[engine].workerSource ?? "", engine).toContain(marker);
      }
    }
    for (const marker of ['"fit"', '"simulate"']) {
      expect(MOLSTUDIO_ENGINES.flashvesper.workerSource ?? "").toContain(marker);
    }
    for (const marker of [".onmessage", '"init"', '"infer"', '"ready"']) {
      expect(MOLSTUDIO_ENGINES.daq.workerSource ?? "").toContain(marker);
    }
  });

  test("<Studio> receives the scene wasm, all six engine options and shared FlashVESPER backend", () => {
    expect(Object.keys(STUDIO_OPTIONS).sort()).toEqual([
      "computeBackend",
      "crystallographyEngine",
      "daqEngine",
      "metricsEngine",
      "surfaceEngine",
      "trajectoryEngine",
      "wasm",
    ]);
    // 0.8's default is `new URL("../assets/molstudio-scene.wasm", import.meta.url)`,
    // which the single-file bundle cannot serve; the option must be the embedded copy.
    expect(STUDIO_OPTIONS.wasm).toBe(SCENE_WASM_URL);
    expect(STUDIO_OPTIONS.surfaceEngine?.wasmUrl).toBe(SURFACE_WASM_URL);
    expect(STUDIO_OPTIONS.surfaceEngine?.makeWorker).toBe(makeSurfaceWorker);
    expect(STUDIO_OPTIONS.metricsEngine?.wasmUrl).toBe(METRICS_WASM_URL);
    expect(STUDIO_OPTIONS.metricsEngine?.makeWorker).toBe(makeMetricsWorker);
    expect(STUDIO_OPTIONS.trajectoryEngine?.wasmUrl).toBe(TRAJECTORY_WASM_URL);
    expect(STUDIO_OPTIONS.trajectoryEngine?.makeWorker).toBe(makeTrajectoryWorker);
    expect(STUDIO_OPTIONS.crystallographyEngine?.wasmUrl).toBe(CRYSTALLOGRAPHY_WASM_URL);
    expect(STUDIO_OPTIONS.crystallographyEngine?.makeWorker).toBe(makeCrystallographyWorker);
    expect(STUDIO_OPTIONS.daqEngine?.wasmUrl).toBe(DAQ_WASM_URL);
    expect(STUDIO_OPTIONS.daqEngine?.makeCpuWorker).toBe(makeDaqCpuWorker);
    expect(STUDIO_OPTIONS.computeBackend).toBe(FLASHVESPER_BACKEND);
    expect(typeof STUDIO_OPTIONS.computeBackend?.simulateMap).toBe("function");
    expect(typeof STUDIO_OPTIONS.computeBackend?.fitToMap).toBe("function");
    // Shared singleton backend must not be disposed when one tab closes.
    expect(STUDIO_OPTIONS.computeBackend?.dispose).toBeUndefined();

    // The packaged workerUrl/cpuWorkerUrl defaults are the broken import.meta.url
    // path; leaving preferMainThread unset is what lets the worker tier be tried first.
    for (const assets of [
      STUDIO_OPTIONS.surfaceEngine,
      STUDIO_OPTIONS.metricsEngine,
      STUDIO_OPTIONS.trajectoryEngine,
      STUDIO_OPTIONS.crystallographyEngine,
    ]) {
      expect(assets?.workerUrl).toBeUndefined();
      expect(assets?.preferMainThread).toBeUndefined();
    }
    expect(STUDIO_OPTIONS.daqEngine?.cpuWorkerUrl).toBeUndefined();
    expect(STUDIO_OPTIONS.daqEngine?.preferMainThread).toBeUndefined();
  });

  test("the embedded scene kernel drives MolStudio 0.8's controller (createHeadless + loadStructure)", async () => {
    // A digest check cannot catch a missing `wasm` option: the packaged default
    // is an import.meta.url path that does not exist in the single-file shell.
    // Creating the headless controller from the embedded data URL proves the
    // option value itself works against the installed core.
    const pdb = [
      "ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00 20.00           N",
      "ATOM      2  CA  ALA A   1       1.458   0.000   0.000  1.00 20.00           C",
      "ATOM      3  C   ALA A   1       2.009   1.420   0.000  1.00 20.00           C",
      "ATOM      4  O   ALA A   1       1.251   2.390   0.000  1.00 20.00           O",
      "END",
    ].join("\n");
    const studio = await SceneStudio.createHeadless(SCENE_WASM_URL);
    try {
      await studio.loadStructure({
        data: new TextEncoder().encode(pdb),
        format: "pdb",
        label: "smoke",
      });
      const objects = studio.getSnapshot().objects;
      expect(objects.map((object) => ({ kind: object.kind, label: object.label }))).toEqual([
        { kind: "structure", label: "smoke" },
      ]);
    } finally {
      studio.dispose();
    }
  }, 20_000);

  test("every worker factory throws (for the main-thread fallback) when the platform cannot make one", () => {
    const target = globalThis as Record<string, unknown>;
    const savedWorker = target.Worker;
    const savedBlob = target.Blob;
    const factories = [
      makeSurfaceWorker,
      makeMetricsWorker,
      makeTrajectoryWorker,
      makeFlashVesperWorker,
      makeFlashVesperCpuWorker,
      makeCrystallographyWorker,
      makeDaqCpuWorker,
    ];
    try {
      target.Worker = undefined;
      for (const factory of factories) expect(() => factory()).toThrow();
      target.Worker = savedWorker;
      target.Blob = undefined;
      for (const factory of factories) expect(() => factory()).toThrow();
    } finally {
      target.Worker = savedWorker;
      target.Blob = savedBlob;
    }
  });
});
