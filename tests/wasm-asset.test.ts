/**
 * The wasm engines are embedded in this plugin's client bundle, so their bytes
 * are a *copy* of the installed `@molstudio/core` — and a copy can go stale.
 * `bun run sync:molstudio-assets` regenerates
 * `src/client/generated/molstudio-assets.ts`; this file fails the gate when a
 * dependency bump lands without it, and proves each embedded module is a real
 * engine rather than a truncated asset.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { MOLSTUDIO_CORE_VERSION, MOLSTUDIO_ENGINES } from "../src/client/generated/molstudio-assets";
import {
  METRICS_WASM_URL,
  STUDIO_OPTIONS,
  SURFACE_WASM_URL,
  TRAJECTORY_WASM_URL,
  VESPER_WASM_URL,
  makeMetricsWorker,
  makeSurfaceWorker,
  makeTrajectoryWorker,
  makeVesperCpuWorker,
  makeVesperWorker,
} from "../src/client/engines";

const root = join(import.meta.dir, "..");
const coreDist = join(root, "node_modules/@molstudio/core/dist");
const DATA_URL_PREFIX = "data:application/wasm;base64,";
const sha256 = (bytes: Uint8Array): string => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

const SYNC_HINT = "Rerun `bun run sync:molstudio-assets`; see scripts/sync-molstudio-assets.ts.";

/**
 * Upstream file names per engine. They are read from the installed package, so
 * a rename upstream fails this file instead of silently checking nothing.
 */
const ENGINE_FILES = {
  surface: { wasm: "molstudio-wasm-engine.wasm", worker: "worker.js", module: "wasm-core.js" },
  metrics: { wasm: "molstudio-metrics.wasm", worker: "metrics-worker.js", module: "metrics-wasm.js" },
  trajectory: { wasm: "molstudio-trajectory.wasm", worker: "trajectory-worker.js", module: "trajectory-wasm.js" },
  vesper: { wasm: "molstudio-vesper.wasm", worker: "vesper-worker.js", module: "vesper-wasm.js" },
} as const;

/**
 * A few ABI exports per engine. 0.3.5's surface module also carries the US-align
 * (`sp_*`/`us_*`) kernels, which is why superposition needs no second wasm.
 */
const ENGINE_ABI = {
  surface: [
    "grid_begin",
    "grid_commit",
    "grid_ptr",
    "grid_len",
    "mc_mesh",
    "mc_lines",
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
  vesper: ["vesper_abi_version", "vesper_fit_prepare", "vesper_sim_run", "vesper_wgsl_len"],
} as const;

describe("embedded MolStudio engine assets", () => {
  test("the copies match the installed @molstudio/core (rerun the sync script on a bump)", () => {
    const pkg = JSON.parse(readFileSync(join(root, "node_modules/@molstudio/core/package.json"), "utf8")) as {
      version: string;
    };
    expect(pkg.version, SYNC_HINT).toBe(MOLSTUDIO_CORE_VERSION);
    expect(Object.keys(MOLSTUDIO_ENGINES).sort()).toEqual(["metrics", "surface", "trajectory", "vesper"]);

    for (const [key, asset] of Object.entries(MOLSTUDIO_ENGINES)) {
      const files = ENGINE_FILES[key as keyof typeof ENGINE_FILES];
      const installedWasm = readFileSync(join(coreDist, "assets", files.wasm));
      expect(installedWasm.byteLength, SYNC_HINT).toBe(asset.wasmBytes);
      expect(sha256(installedWasm), SYNC_HINT).toBe(asset.wasmSha256);
      expect(sha256(readFileSync(join(coreDist, "compute", files.worker))), SYNC_HINT).toBe(asset.workerSha256);
      expect(sha256(readFileSync(join(coreDist, "compute", files.module))), SYNC_HINT).toBe(asset.moduleSha256);
      console.log(`[wasm] ${key}: ${asset.wasmBytes} B module, ${asset.workerSource.length} B worker source`);
    }

    // Vesper's CPU fallback is a second worker with its own digest pair.
    const vesper = MOLSTUDIO_ENGINES.vesper;
    expect(vesper.cpuWorkerSource, SYNC_HINT).toBeDefined();
    expect(vesper.cpuWorkerSha256, SYNC_HINT).toBeDefined();
    expect(vesper.cpuWorkerModuleSha256, SYNC_HINT).toBeDefined();
    const cpuWorker = readFileSync(join(coreDist, "compute/vesper-cpu-worker.js"));
    expect(sha256(cpuWorker), SYNC_HINT).toBe(vesper.cpuWorkerSha256 as string);
    expect(sha256(readFileSync(join(coreDist, "compute/vesper-wasm.js"))), SYNC_HINT).toBe(
      vesper.cpuWorkerModuleSha256 as string,
    );
    expect((vesper.cpuWorkerSource as string).length).toBeGreaterThan(0);
  });

  test("every wasm URL is self-contained: a data URL that decodes to those bytes", () => {
    const urls = {
      surface: SURFACE_WASM_URL,
      metrics: METRICS_WASM_URL,
      trajectory: TRAJECTORY_WASM_URL,
      vesper: VESPER_WASM_URL,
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
      vesper: makeVesperWorker,
      "vesper-cpu": makeVesperCpuWorker,
    } as const;
    const sources: Record<string, string> = {
      surface: MOLSTUDIO_ENGINES.surface.workerSource,
      metrics: MOLSTUDIO_ENGINES.metrics.workerSource,
      trajectory: MOLSTUDIO_ENGINES.trajectory.workerSource,
      vesper: MOLSTUDIO_ENGINES.vesper.workerSource,
      "vesper-cpu": MOLSTUDIO_ENGINES.vesper.cpuWorkerSource ?? "",
    };
    for (const [key, source] of Object.entries(sources)) {
      // The worker runs from a blob URL as a classic script: module syntax or an
      // `import.meta` reference would fail in the worker before it can post `ready`.
      expect(() => new Function(source), key).not.toThrow();
      expect(source.includes("import.meta"), key).toBe(false);
      expect(source).toContain("self.onmessage");
      expect(key in workers).toBe(true);
    }
  });

  test("the worker tier's scripts speak their protocols", () => {
    for (const marker of ["self.onmessage", '"init"', '"mesh"', '"lines"', '"ready"']) {
      expect(MOLSTUDIO_ENGINES.surface.workerSource).toContain(marker);
    }
    // Keep the downsample protocol markers so a stale worker from an older
    // package is still caught, even though open no longer requires it.
    for (const marker of ['"downsample"', '"downsampled"']) {
      expect(MOLSTUDIO_ENGINES.surface.workerSource).toContain(marker);
    }
    // The analysis workers answer the same request/reply shape.
    for (const engine of ["metrics", "trajectory", "vesper"] as const) {
      for (const marker of ['"init"', '"ready"', "self.onmessage"]) {
        expect(MOLSTUDIO_ENGINES[engine].workerSource, engine).toContain(marker);
      }
    }
  });

  test("<Studio> receives exactly the four engine options", () => {
    expect(Object.keys(STUDIO_OPTIONS).sort()).toEqual([
      "metricsEngine",
      "surfaceEngine",
      "trajectoryEngine",
      "vesperEngine",
    ]);
    expect(STUDIO_OPTIONS.surfaceEngine?.wasmUrl).toBe(SURFACE_WASM_URL);
    expect(STUDIO_OPTIONS.surfaceEngine?.makeWorker).toBe(makeSurfaceWorker);
    expect(STUDIO_OPTIONS.metricsEngine?.wasmUrl).toBe(METRICS_WASM_URL);
    expect(STUDIO_OPTIONS.metricsEngine?.makeWorker).toBe(makeMetricsWorker);
    expect(STUDIO_OPTIONS.trajectoryEngine?.wasmUrl).toBe(TRAJECTORY_WASM_URL);
    expect(STUDIO_OPTIONS.trajectoryEngine?.makeWorker).toBe(makeTrajectoryWorker);
    expect(STUDIO_OPTIONS.vesperEngine?.wasmUrl).toBe(VESPER_WASM_URL);
    expect(STUDIO_OPTIONS.vesperEngine?.makeWorker).toBe(makeVesperWorker);
    expect(STUDIO_OPTIONS.vesperEngine?.makeCpuWorker).toBe(makeVesperCpuWorker);

    // The packaged workerUrl/cpuWorkerUrl defaults are the broken import.meta.url
    // path; leaving preferMainThread unset is what lets the worker tier be tried first.
    for (const assets of Object.values(STUDIO_OPTIONS)) {
      expect(assets?.workerUrl).toBeUndefined();
      expect(assets?.preferMainThread).toBeUndefined();
    }
  });

  test("every worker factory throws (for the main-thread fallback) when the platform cannot make one", () => {
    const target = globalThis as Record<string, unknown>;
    const savedWorker = target.Worker;
    const savedBlob = target.Blob;
    const factories = [makeSurfaceWorker, makeMetricsWorker, makeTrajectoryWorker, makeVesperWorker, makeVesperCpuWorker];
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
