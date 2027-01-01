/**
 * Unit tests for the host half's tool and route.
 *
 * `defineTool` and `ctx.webServer` are framework calls, so they are not faked
 * at their own level: a hand-written `ctx` captures what the plugin registers,
 * and the tests then drive the *captured* definition and handler directly. That
 * covers everything this plugin actually owns — the target mapping, the cwd
 * rule, the canonical value, the auth fence and the wire envelope — without
 * standing up cordis or a listener.
 */

import { describe, expect, test } from "bun:test";
import type { Context } from "@deepseek-ai/cordis";
import { assertSupportedJsonSchema } from "@deepseek-ai/dsh-tools";
import { apply } from "../src/index";
import { COMMAND_WAIT_MS, CommandRegistry } from "../src/host/commands";
import { FILE_ROUTE_PATH, LS_ROUTE_PATH, WRITE_ROUTE_PATH } from "../src/host/fs-route";
import { OpenRegistry } from "../src/host/registry";
import {
  COMMAND_ROUTE_PATH,
  COMMAND_HOLD_MS,
  OPEN_ROUTE_PATH,
  RESULT_ROUTE_PATH,
  registerCommandRoutes,
  registerOpenRoute,
} from "../src/host/route";
import {
  BIO_ADD_TOOL,
  BIO_ALIGN_TOOL,
  BIO_ANALYZE_TOOL,
  BIO_CROSSLINKS_TOOL,
  BIO_DOCKING_TOOL,
  BIO_FIT_TOOL,
  BIO_INTERACTIONS_TOOL,
  BIO_MEASURE_TOOL,
  BIO_MORPH_TOOL,
  BIO_OPEN_TOOL,
  BIO_SEQUENCE_TOOL,
  registerAnalysisTools,
  registerViewerTools,
} from "../src/host/tool";
import { resolveOpen as resolveOpenTarget } from "../src/host/target";

const ALL_TOOLS = [
  BIO_ADD_TOOL,
  BIO_ALIGN_TOOL,
  BIO_ANALYZE_TOOL,
  BIO_CROSSLINKS_TOOL,
  BIO_DOCKING_TOOL,
  BIO_FIT_TOOL,
  BIO_INTERACTIONS_TOOL,
  BIO_MEASURE_TOOL,
  BIO_MORPH_TOOL,
  BIO_OPEN_TOOL,
  BIO_SEQUENCE_TOOL,
].sort();

const ALL_ROUTES = [
  OPEN_ROUTE_PATH,
  COMMAND_ROUTE_PATH,
  RESULT_ROUTE_PATH,
  LS_ROUTE_PATH,
  FILE_ROUTE_PATH,
  WRITE_ROUTE_PATH,
].sort();

function resolveOpen(
  target: string,
  title: string | undefined,
  cwd: string | undefined,
): ReturnType<typeof resolveOpenTarget> {
  return resolveOpenTarget(target, title, cwd, "open");
}
import type { OpenRequest } from "../src/shared/opens";

// ── the fake host ───────────────────────────────────────────────────────────

/** The subset of the tool definition the fake registry captured.
 *
 * `defineTool` compiles the author-facing parameter/output DSL into raw JSON
 * Schema before returning, so `parameters` and `output.schema` are the
 * model-visible JSON Schema (root `required` array, no per-property `required`). */
interface CapturedTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: {
    readonly type?: string;
    readonly properties?: Record<string, { type?: string; description?: string }>;
    readonly required?: string[];
  };
  readonly output: {
    readonly schema: {
      readonly type?: string;
      readonly additionalProperties?: boolean;
      readonly properties?: Record<string, { type?: string }>;
      readonly required?: string[];
    };
    render(args: unknown, value: unknown): Array<{ type: string; text: string }>;
  };
  execute(args: Record<string, unknown>, exec: unknown): Promise<Record<string, unknown>>;
}

/** One route the fake web server captured. */
interface CapturedRoute {
  readonly kind: string;
  readonly path: string;
  readonly handler: unknown;
}

interface FakeRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  /** Present for a POST: `readJsonBody` iterates the request stream. */
  body?: string;
  [Symbol.asyncIterator](): AsyncIterableIterator<string>;
}

interface FakeResponse {
  statusCode: number;
  headersSent: boolean;
  status: number | undefined;
  headers: Record<string, string> | undefined;
  body: string | undefined;
  destroyed: boolean;
  writeHead(status: number, headers?: Record<string, string>): void;
  end(body?: string): void;
  destroy(): void;
  once(event: string, listener: () => void): void;
  off(event: string, listener: () => void): void;
  /** Simulate the client hanging up mid-poll. */
  fireClose(): void;
}

function fakeResponse(): FakeResponse {
  let closeListener: (() => void) | undefined;
  return {
    statusCode: 200,
    headersSent: false,
    status: undefined,
    headers: undefined,
    body: undefined,
    destroyed: false,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      this.body = body;
    },
    destroy() {
      this.destroyed = true;
    },
    once(event, listener) {
      if (event === "close") closeListener = listener;
    },
    off(event, listener) {
      if (event === "close" && closeListener === listener) closeListener = undefined;
    },
    fireClose() {
      closeListener?.();
    },
  };
}

interface Harness {
  readonly ctx: Context;
  readonly tools: unknown[];
  readonly routes: CapturedRoute[];
  readonly warnings: string[];
  readonly infos: string[];
  readonly unregistered: string[];
  readonly removed: string[];
  /** The disposer each `ctx.effect` body returned, in call order (root or scoped). */
  readonly effects: Array<() => void>;
  /** Every dependency list `ctx.inject` was called with, in call order. */
  readonly injectDeps: string[][];
  /**
   * Services the plugin asked for through `ctx.get`, in call order. Admission
   * is the host webserver's job since DSH 0.3.0 (its `auth` defaults to
   * `'required'` and it answers before the handler runs), so these routes must
   * never read the connection service.
   */
  readonly readServices: string[];
  /**
   * Ordering log: `inject:<deps>` when `ctx.inject` is called, `register-tool`
   * and `register-route` when a registration reaches the fake service. This is
   * what pins "registration happens inside the injected callback, never at
   * apply() time" without depending on how `apply` is written.
   */
  readonly events: string[];
  /** The provider comes up: make the services visible and run the injected callback. */
  provideServices(): void;
}

interface HostOptions {
  /** `false` omits the service, i.e. a host that does not provide it. */
  readonly tools?: boolean;
  readonly webServer?: boolean;
  readonly workingDirectory?: unknown;
  /**
   * Model the real host: `get()` sees no service until `ctx.inject` runs its
   * callback, because this plugin activates before the host provides them.
   * `false` (the default) keeps them visible from the start, which is what the
   * direct `register*` tests need.
   */
  readonly providerLate?: boolean;
  /**
   * What `ctx.inject` does: run its callback now (a host whose services are
   * already up), only when the test asks (the provider arriving late — the real
   * case), or never (a stripped-down host).
   */
  readonly inject?: "now" | "manual" | "never";
}

/**
 * A cordis context stand-in.
 *
 * `get` serves the provided services (once the provider is up), `effect` runs
 * its body immediately and keeps the disposer, `inject` records its dependency
 * list and runs its callback when the test says so, and the logger records.
 */
function fakeHost(options: HostOptions = {}): Harness {
  const tools: unknown[] = [];
  const routes: CapturedRoute[] = [];
  const warnings: string[] = [];
  const infos: string[] = [];
  const unregistered: string[] = [];
  const removed: string[] = [];
  const effects: Array<() => void> = [];
  const injectDeps: string[][] = [];
  const events: string[] = [];
  const pending: Array<() => void> = [];
  const mode = options.inject ?? "now";
  // A late provider is the real host: nothing is readable until `ctx.inject`
  // has run the callback that waited for it.
  let servicesUp = options.providerLate !== true;

  const provided: Record<string, unknown> = {};
  if (options.tools !== false) {
    provided["tools"] = {
      register(definition: unknown) {
        tools.push(definition);
        events.push("register-tool");
        const named = definition as { name?: string };
        return () => {
          unregistered.push(named.name ?? "?");
        };
      },
    };
  }
  if (options.webServer !== false) {
    provided["webServer"] = {
      register(route: CapturedRoute) {
        routes.push(route);
        events.push("register-route");
        return () => {
          removed.push(route.path);
        };
      },
    };
  }
  if (options.workingDirectory !== undefined) provided["workingDirectory"] = options.workingDirectory;

  const logger = {
    info: (...args: unknown[]) => {
      infos.push(args.map(String).join(" "));
    },
    warn: (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    },
  };
  const readServices: string[] = [];
  const get = (name: string): unknown => {
    if (servicesUp) readServices.push(name);
    return servicesUp ? provided[name] : undefined;
  };
  const effect = (execute: () => () => void): (() => void) => {
    effects.push(execute());
    return () => {};
  };

  // The child context `ctx.inject` hands its callback: the same services and
  // the same effect collection. What matters is WHEN it becomes usable.
  const scoped = { logger, effect, get };

  const ctx = {
    logger,
    effect,
    get,
    inject: (deps: string[], callback: (scope: unknown) => void) => {
      injectDeps.push([...deps]);
      events.push(`inject:${deps.join(",")}`);
      const run = (): void => {
        servicesUp = true;
        callback(scoped);
      };
      if (mode === "now") run();
      else if (mode === "manual") pending.push(run);
      return undefined;
    },
  };

  return {
    ctx: ctx as unknown as Context,
    tools,
    routes,
    warnings,
    infos,
    unregistered,
    removed,
    effects,
    injectDeps,
    events,
    readServices,
    provideServices: () => {
      for (const run of pending.splice(0)) run();
    },
  };
}

/** The captured `bio_open` definition, or a loud failure. */
function toolNamed(harness: Harness, name: string): CapturedTool {
  const definition = harness.tools.find((entry) => (entry as CapturedTool).name === name);
  if (definition === undefined) throw new Error(`tool ${name} was not registered`);
  return definition as CapturedTool;
}

function bioOpen(harness: Harness): CapturedTool {
  return toolNamed(harness, BIO_OPEN_TOOL);
}

function bioAdd(harness: Harness): CapturedTool {
  return toolNamed(harness, BIO_ADD_TOOL);
}

/** A `ToolRunContext` stand-in: only `signal` and `agent.session` are read. */
function fakeExec(options: { sessionId?: string; headerCwd?: string; agent?: boolean; signal?: AbortSignal } = {}): unknown {
  const signal = options.signal ?? new AbortController().signal;
  if (options.agent === false) return { signal, agent: undefined };
  return {
    signal,
    agent: {
      session: {
        id: options.sessionId ?? "s1",
        header: options.headerCwd === undefined ? {} : { cwd: options.headerCwd },
      },
    },
  };
}

/** A request the route handler can read. */
function fakeRequest(url: string, method = "GET", body?: string): FakeRequest {
  return {
    method,
    url,
    headers: { host: "127.0.0.1:59290" },
    ...(body === undefined ? {} : { body }),
    async *[Symbol.asyncIterator](): AsyncIterableIterator<string> {
      if (body !== undefined) yield body;
    },
  };
}

/** The captured route handler for one path, typed for the fakes above. */
function routeHandler(
  harness: Harness,
  path = harness.routes[0]?.path,
): (req: FakeRequest, res: FakeResponse) => void | Promise<void> {
  const route = harness.routes.find((entry) => entry.path === path);
  if (route === undefined) throw new Error(`no route was registered at ${String(path)}`);
  return route.handler as (req: FakeRequest, res: FakeResponse) => void | Promise<void>;
}

// ── target → request mapping ────────────────────────────────────────────────

describe("resolveOpen: files", () => {
  test("maps an absolute path to a file request with the detected format", () => {
    expect(resolveOpen("/data/1abc.pdb", undefined, undefined)).toEqual({
      kind: "file",
      request: { kind: "file", mode: "open", path: "/data/1abc.pdb", title: "1abc.pdb", formatId: "pdb" },
      target: "/data/1abc.pdb",
      title: "1abc.pdb",
    });
  });

  test("resolves a relative path against the session cwd", () => {
    const resolved = resolveOpen("models/1abc.cif", undefined, "/work/session");
    expect(resolved.request).toEqual({
      kind: "file",
      mode: "open",
      path: "/work/session/models/1abc.cif",
      title: "1abc.cif",
      formatId: "mmcif",
    });
  });

  test("accepts Binary CIF as the mmCIF format", () => {
    expect(resolveOpen("/data/1abc.bcif", undefined, undefined).request).toEqual({
      kind: "file",
      mode: "open",
      path: "/data/1abc.bcif",
      title: "1abc.bcif",
      formatId: "mmcif",
    });
  });

  test("normalises a path before it is queued", () => {
    const resolved = resolveOpen("./models/../1abc.ent", undefined, "/work/session");
    expect(resolved.target).toBe("/work/session/1abc.ent");
    expect(resolved.request).toMatchObject({ formatId: "pdb" });
  });

  test("accepts a compressed file and titles it without the .gz suffix", () => {
    const resolved = resolveOpen("/data/map.mrc.gz", undefined, undefined);
    expect(resolved.request).toEqual({
      kind: "file",
      mode: "open",
      path: "/data/map.mrc.gz",
      title: "map.mrc",
      formatId: "ccp4",
    });
  });

  test("accepts a markers file (rendered by the viewer, not Mol*)", () => {
    expect(resolveOpen("/data/site.cmm", undefined, undefined).request).toMatchObject({ formatId: "cmm" });
  });

  test("keeps a caller-supplied title, and treats a blank one as absent", () => {
    expect(resolveOpen("/data/1abc.pdb", "My structure", undefined).title).toBe("My structure");
    expect(resolveOpen("/data/1abc.pdb", "   ", undefined).title).toBe("1abc.pdb");
  });

  test("refuses an unsupported extension with the supported list", () => {
    expect(() => resolveOpen("/data/notes.txt", undefined, undefined)).toThrow(
      /not a supported biomolecular file.*Supported extensions: .*pdb/s,
    );
  });

  test("refuses a relative path in a session without a working directory", () => {
    expect(() => resolveOpen("1abc.pdb", undefined, undefined)).toThrow(/no working directory/);
    expect(() => resolveOpen("1abc.pdb", undefined, "")).toThrow(/no working directory/);
  });

  test("does not stat the file: a supported name is enough to queue it", () => {
    // Existence is the viewer's problem (it fetches); the tool's contract is the
    // format table, so a missing-but-supported path still maps cleanly.
    expect(resolveOpen("/nowhere/at/all/1abc.pdb", undefined, undefined).kind).toBe("file");
  });
});

describe("resolveOpen: structures", () => {
  test("normalises a PDB accession", () => {
    expect(resolveOpen("pdb:1cbs", undefined, undefined)).toEqual({
      kind: "structure",
      request: { kind: "structure", mode: "open", source: "pdb", id: "1CBS", title: "PDB 1CBS" },
      target: "pdb:1CBS",
      title: "PDB 1CBS",
    });
  });

  test("accepts the AlphaFold alias and normalises the accession", () => {
    expect(resolveOpen("alphafold:p00533", undefined, undefined).request).toEqual({
      kind: "structure",
      mode: "open",
      source: "alphafold",
      id: "P00533",
      title: "AlphaFold P00533",
    });
    expect(resolveOpen("af:P00533", undefined, undefined).request).toMatchObject({ source: "alphafold" });
  });

  test("normalises an EMDB id with and without its EMD- prefix", () => {
    expect(resolveOpen("emdb:1234", undefined, undefined)).toMatchObject({
      target: "emdb:EMD-1234",
      request: { kind: "structure", mode: "open", source: "emdb", id: "EMD-1234", title: "EMDB EMD-1234" },
    });
    expect(resolveOpen("emdb:EMD-1234", undefined, undefined).target).toBe("emdb:EMD-1234");
  });

  test("normalises an X-ray density target and accepts the xray-density alias", () => {
    expect(resolveOpen("xray:1cbs", undefined, undefined)).toEqual({
      kind: "structure",
      request: { kind: "structure", mode: "open", source: "xray", id: "1CBS", title: "X-ray Density 1CBS" },
      target: "xray:1CBS",
      title: "X-ray Density 1CBS",
    });
    expect(resolveOpen("xray-density:1cbs", undefined, undefined).request).toMatchObject({
      source: "xray",
      id: "1CBS",
    });
  });

  test("normalises PubChem, PDB CCD, SMILES, and ESM Atlas targets", () => {
    expect(resolveOpen("pubchem:aspirin", undefined, undefined).request).toMatchObject({
      source: "pubchem",
      id: "aspirin",
      title: "PubChem aspirin",
    });
    expect(resolveOpen("ccd:atp", undefined, undefined).request).toMatchObject({
      source: "ccd",
      id: "ATP",
      title: "CCD ATP",
    });
    expect(resolveOpen("smiles:CCO", undefined, undefined).request).toMatchObject({
      source: "smiles",
      id: "CCO",
      title: "SMILES CCO",
    });
    expect(resolveOpen("esm:mgyp001480526517", undefined, undefined).request).toMatchObject({
      source: "esmatlas",
      id: "MGYP001480526517",
      title: "ESM Atlas MGYP001480526517",
    });
  });

  test("a caller-supplied title wins for a structure too", () => {
    expect(resolveOpen("pdb:1cbs", "Cellular retinoic acid-binding protein", undefined).title).toBe(
      "Cellular retinoic acid-binding protein",
    );
  });

  test("a structure target needs no working directory", () => {
    expect(resolveOpen("pdb:1cbs", undefined, undefined).kind).toBe("structure");
  });
});

describe("resolveOpen: rejections", () => {
  test("refuses an empty target", () => {
    expect(() => resolveOpen("   ", undefined, "/work")).toThrow(/empty/);
  });

  test("refuses a malformed PDB id", () => {
    expect(() => resolveOpen("pdb:zz", undefined, "/work")).toThrow(/not a 4-character PDB id/);
  });

  test("refuses a malformed UniProt accession", () => {
    expect(() => resolveOpen("alphafold:123", undefined, "/work")).toThrow(/not a UniProt accession/);
  });

  test("refuses a malformed EMDB id", () => {
    expect(() => resolveOpen("emdb:EMD-", undefined, "/work")).toThrow(/not an EMDB id/);
  });

  test("refuses a malformed X-ray density PDB id", () => {
    expect(() => resolveOpen("xray:zz", undefined, "/work")).toThrow(/not a 4-character PDB id/);
  });

  test("refuses an unknown source prefix instead of reading it as a path", () => {
    expect(() => resolveOpen("ncbi:1cbs", undefined, "/work")).toThrow(/unknown source "ncbi"/);
  });
});

// ── the tool ────────────────────────────────────────────────────────────────

describe("bio_open registration", () => {
  test("the registered output schemas satisfy the host's enforced JSON-Schema subset", () => {
    // DSH 0.2.2's `ToolsService.register` throws `JsonSchemaError` unless the
    // compiled output schema stays inside the enforced subset — a check a fake
    // ctx cannot see. Validate with the installed 0.2.2 validator so an edit to
    // OUTPUT_SCHEMA / defineTool fails in CI instead of at real-host registration.
    const host = fakeHost();
    registerViewerTools(host.ctx, new OpenRegistry());
    expect(host.tools.length).toBeGreaterThan(0);
    for (const tool of host.tools as CapturedTool[]) {
      expect(() => assertSupportedJsonSchema(tool.output.schema)).not.toThrow();
    }
  });

  test("registers bio_open and bio_add", () => {
    const host = fakeHost();
    registerViewerTools(host.ctx, new OpenRegistry());
    expect(host.tools.map((entry) => (entry as CapturedTool).name).sort()).toEqual(
      [BIO_ADD_TOOL, BIO_OPEN_TOOL, BIO_SEQUENCE_TOOL].sort(),
    );
    const definition = bioOpen(host);
    expect(definition.name).toBe(BIO_OPEN_TOOL);
    // The description has to steer the model away from the generic tool.
    expect(definition.description).toContain("sidebar_open");
    expect(definition.description).toContain("pdb:1cbs");
    expect(definition.description).toContain("alphafold:P00533");
    expect(definition.description).toContain("emdb:EMD-1234");
    expect(definition.description).toContain("xray:1cbs");
    expect(definition.description).toContain("bio_add");
    expect(definition.description).toContain("pdb");
    expect(typeof definition.execute).toBe("function");
    expect(typeof definition.output.render).toBe("function");

    const add = bioAdd(host);
    expect(add.description).toContain("stack");
    expect(add.description).toContain("bio_open");
    expect(add.description).toContain("pdb:1cbs");
    expect(add.description).toContain("xray:1cbs");
  });

  test("declares target as the only required parameter, and a closed output object", () => {
    const host = fakeHost();
    registerViewerTools(host.ctx, new OpenRegistry());
    const definition = bioOpen(host);

    expect(definition.parameters.type).toBe("object");
    expect(definition.parameters.properties?.["target"]?.type).toBe("string");
    expect(definition.parameters.properties?.["target"]?.description).toContain("pdb:1cbs");
    expect(definition.parameters.properties?.["target"]?.description).toContain("xray:1cbs");
    expect(definition.parameters.required).toEqual(["target"]);
    expect(definition.parameters.properties?.["title"]?.type).toBe("string");

    expect(definition.output.schema.type).toBe("object");
    expect(definition.output.schema.additionalProperties).toBe(false);
    const properties = Object.keys(definition.output.schema.properties ?? {}).sort();
    expect(properties).toEqual(["delivered", "kind", "target", "title"]);
    expect([...(definition.output.schema.required ?? [])].sort()).toEqual(properties);
  });

  test("bio_sequence resolves ordered frames and queues a sequence request", async () => {
    const host = fakeHost();
    const registry = new OpenRegistry();
    registerViewerTools(host.ctx, registry);
    const definition = toolNamed(host, BIO_SEQUENCE_TOOL);
    expect(definition.parameters.required).toEqual(["paths"]);
    const pending = definition.execute(
      { paths: ["frames/b.pdb", "frames/a.mmcif"], label: "ensemble", sort: "none", mode: "add" },
      fakeExec({ headerCwd: "/work" }),
    );
    const queued = await registry.wait("s1", { signal: new AbortController().signal, timeoutMs: 0 });
    expect(queued).toEqual({
      kind: "sequence",
      mode: "add",
      paths: ["/work/frames/b.pdb", "/work/frames/a.mmcif"],
      title: "ensemble",
      sort: "none",
    });
    expect(await pending).toEqual({
      kind: "sequence",
      paths: ["/work/frames/b.pdb", "/work/frames/a.mmcif"],
      title: "ensemble",
      delivered: false,
    });
    await expect(
      definition.execute({ paths: ["map.mrc"] }, fakeExec({ headerCwd: "/work" })),
    ).rejects.toThrow(/only accepts structure or molecule/);
  });

  test("degrades with a warning when the host has no tool registry", () => {
    const host = fakeHost({ tools: false });
    const dispose = registerViewerTools(host.ctx, new OpenRegistry());
    expect(typeof dispose).toBe("function");
    expect(host.tools).toHaveLength(0);
    expect(host.warnings.join("\n")).toContain("no tool registry");
    expect(host.warnings.join("\n")).toContain("bio_open");
    expect(host.warnings.join("\n")).toContain("bio_add");
  });
});

describe("bio_open execute", () => {
  test("queues a file resolved against the committed working directory", async () => {
    const registry = new OpenRegistry();
    const host = fakeHost({ workingDirectory: { get: () => "/committed" } });
    registerViewerTools(host.ctx, registry);

    const result = await bioOpen(host).execute({ target: "1abc.pdb" }, fakeExec({ headerCwd: "/original" }));
    expect(result).toEqual({
      kind: "file",
      target: "/committed/1abc.pdb",
      title: "1abc.pdb",
      delivered: false,
    });
    expect(await registry.wait("s1", { signal: new AbortController().signal, timeoutMs: 0 })).toEqual({
      kind: "file",
      mode: "open",
      path: "/committed/1abc.pdb",
      title: "1abc.pdb",
      formatId: "pdb",
    });
  });

  test("falls back to the session header cwd when the service has no value", async () => {
    const registry = new OpenRegistry();
    const host = fakeHost({ workingDirectory: { get: () => "" } });
    registerViewerTools(host.ctx, registry);

    const result = await bioOpen(host).execute({ target: "1abc.pdb" }, fakeExec({ headerCwd: "/original" }));
    expect(result["target"]).toBe("/original/1abc.pdb");
  });

  test("reports delivered:true when the sidebar is already polling", async () => {
    const registry = new OpenRegistry();
    const host = fakeHost();
    registerViewerTools(host.ctx, registry);

    const parked = registry.wait("s1", { signal: new AbortController().signal, timeoutMs: 1_000 });
    const result = await bioOpen(host).execute({ target: "pdb:1cbs" }, fakeExec());
    expect(result).toEqual({ kind: "structure", target: "pdb:1CBS", title: "PDB 1CBS", delivered: true });
    expect(await parked).toEqual({
      kind: "structure",
      mode: "open",
      source: "pdb",
      id: "1CBS",
      title: "PDB 1CBS",
    });
  });

  test("queues a database structure for the calling session only", async () => {
    const registry = new OpenRegistry();
    const host = fakeHost();
    registerViewerTools(host.ctx, registry);

    await bioOpen(host).execute({ target: "emdb:1234" }, fakeExec({ sessionId: "s7" }));
    expect(registry.hasWaiter("s7")).toBe(false);
    expect(await registry.wait("s1", { signal: new AbortController().signal, timeoutMs: 0 })).toBeNull();
    expect(await registry.wait("s7", { signal: new AbortController().signal, timeoutMs: 0 })).toEqual({
      kind: "structure",
      mode: "open",
      source: "emdb",
      id: "EMD-1234",
      title: "EMDB EMD-1234",
    });
  });

  test("throws the canonical error without an initiating agent", async () => {
    const host = fakeHost();
    registerViewerTools(host.ctx, new OpenRegistry());
    await expect(bioOpen(host).execute({ target: "pdb:1cbs" }, fakeExec({ agent: false }))).rejects.toThrow(
      /bio_open requires an initiating agent/,
    );
  });

  test("propagates a rejection and queues nothing", async () => {
    const registry = new OpenRegistry();
    const host = fakeHost();
    registerViewerTools(host.ctx, registry);
    await expect(bioOpen(host).execute({ target: "/data/notes.txt" }, fakeExec())).rejects.toThrow(
      /not a supported biomolecular file/,
    );
    expect(await registry.wait("s1", { signal: new AbortController().signal, timeoutMs: 0 })).toBeNull();
  });

  test("an aborted call queues nothing", async () => {
    const registry = new OpenRegistry();
    const host = fakeHost();
    registerViewerTools(host.ctx, registry);
    const controller = new AbortController();
    controller.abort();
    await expect(
      bioOpen(host).execute({ target: "1abc.pdb" }, fakeExec({ signal: controller.signal })),
    ).rejects.toThrow();
    expect(await registry.wait("s1", { signal: new AbortController().signal, timeoutMs: 0 })).toBeNull();
  });

  test("renders a queued open differently from a delivered one", () => {
    const host = fakeHost();
    registerViewerTools(host.ctx, new OpenRegistry());
    const { render } = bioOpen(host).output;
    const value = { kind: "file", target: "/data/1abc.pdb", title: "1abc.pdb" };

    expect(render({}, { ...value, delivered: true })[0]?.text).toContain("Opened file");
    const queued = render({}, { ...value, delivered: false })[0]?.text ?? "";
    expect(queued).toContain("not connected");
    expect(queued).toContain("queued");
  });
});

describe("bio_add execute", () => {
  test("queues the same target as bio_open with mode add", async () => {
    const registry = new OpenRegistry();
    const host = fakeHost();
    registerViewerTools(host.ctx, registry);

    const result = await bioAdd(host).execute({ target: "pdb:1cbs" }, fakeExec());
    expect(result).toEqual({ kind: "structure", target: "pdb:1CBS", title: "PDB 1CBS", delivered: false });
    expect(await registry.wait("s1", { signal: new AbortController().signal, timeoutMs: 0 })).toEqual({
      kind: "structure",
      mode: "add",
      source: "pdb",
      id: "1CBS",
      title: "PDB 1CBS",
    });
  });

  test("renders Added rather than Opened", () => {
    const host = fakeHost();
    registerViewerTools(host.ctx, new OpenRegistry());
    const { render } = bioAdd(host).output;
    const value = { kind: "file", target: "/data/map.mrc", title: "map.mrc", delivered: true };
    expect(render({}, value)[0]?.text).toContain("Added file");
  });
});

// ── the route ───────────────────────────────────────────────────────────────

describe("open route registration", () => {
  test("registers one prefix route at the client's path", () => {
    const host = fakeHost();
    registerOpenRoute(host.ctx, new OpenRegistry());
    expect(host.routes).toHaveLength(1);
    expect(host.routes[0]?.kind).toBe("prefix");
    expect(host.routes[0]?.path).toBe(OPEN_ROUTE_PATH);
    expect(OPEN_ROUTE_PATH).toBe("/bioviewer/open");
    expect(typeof host.routes[0]?.handler).toBe("function");
  });

  test("degrades with a warning when the host has no web server", () => {
    const host = fakeHost({ webServer: false });
    const dispose = registerOpenRoute(host.ctx, new OpenRegistry());
    expect(typeof dispose).toBe("function");
    expect(host.routes).toHaveLength(0);
    expect(host.warnings.join("\n")).toContain("no web server");
  });

  test("returns the route's own disposer", () => {
    const host = fakeHost();
    const dispose = registerOpenRoute(host.ctx, new OpenRegistry());
    dispose();
    expect(host.removed).toEqual([OPEN_ROUTE_PATH]);
  });
});

describe("open route handler", () => {
  function routed(options: { registry?: OpenRegistry } = {}) {
    const host = fakeHost();
    const registry = options.registry ?? new OpenRegistry();
    registerOpenRoute(host.ctx, registry);
    return { host, registry, handler: routeHandler(host) };
  }

  test("answers 200 with the queued request and the no-store envelope", async () => {
    const { registry, handler } = routed();
    const request: OpenRequest = { kind: "structure", mode: "open", source: "pdb", id: "1CBS", title: "PDB 1CBS" };
    registry.enqueue("s1", request);

    const res = fakeResponse();
    await handler(fakeRequest(`${OPEN_ROUTE_PATH}?sessionId=s1`), res);
    expect(res.status).toBe(200);
    expect(res.headers?.["content-type"]).toBe("application/json; charset=utf-8");
    expect(res.headers?.["cache-control"]).toBe("no-store");
    expect(JSON.parse(res.body ?? "")).toEqual({ ok: true, value: { request } });
  });

  test("serves the route without ever reading the connection service", async () => {
    // DSH 0.3.0's webserver admits a route before its handler runs (`auth`
    // defaults to 'required') and deleted `connection.requestRejection()`. The
    // host therefore owns admission: a host with no connection service still
    // gets an answer here, and the plugin must not consult one (the old fence
    // threw TypeError on 0.3.0 and took all five routes down).
    const { host, registry, handler } = routed();
    registry.enqueue("s1", { kind: "structure", mode: "open", source: "pdb", id: "1CBS", title: "PDB 1CBS" });
    const res = fakeResponse();
    await handler(fakeRequest(`${OPEN_ROUTE_PATH}?sessionId=s1`), res);
    expect(res.status).toBe(200);
    expect(host.readServices).not.toContain("connection");
  });

  test("rejects a non-GET method", async () => {
    const { handler } = routed();
    const res = fakeResponse();
    await handler(fakeRequest(`${OPEN_ROUTE_PATH}?sessionId=s1`, "POST"), res);
    expect(res.status).toBe(405);
    expect(JSON.parse(res.body ?? "").error.code).toBe("method-error");
  });

  test("requires sessionId", async () => {
    const { handler } = routed();
    const res = fakeResponse();
    await handler(fakeRequest(OPEN_ROUTE_PATH), res);
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body ?? "").error.code).toBe("bad-request");
  });

  test("404s a deeper path under the prefix route", async () => {
    const { handler } = routed();
    const res = fakeResponse();
    await handler(fakeRequest(`${OPEN_ROUTE_PATH}/anything?sessionId=s1`), res);
    expect(res.status).toBe(404);
  });

  test("frees the waiter and writes nothing when the client hangs up", async () => {
    const { registry, handler } = routed();
    const res = fakeResponse();
    const pending = handler(fakeRequest(`${OPEN_ROUTE_PATH}?sessionId=s1`), res);
    // The handler has parked its waiter by now; the reader navigates away.
    expect(registry.hasWaiter("s1")).toBe(true);
    res.fireClose();
    await pending;
    expect(registry.hasWaiter("s1")).toBe(false);
    expect(res.status).toBeUndefined();
    expect(res.body).toBeUndefined();
    expect(res.destroyed).toBe(false);
  });
});

describe("analysis tool registration", () => {
  test("registers bio_measure and bio_align with schemas in the enforced subset", () => {
    const host = fakeHost();
    registerAnalysisTools(host.ctx, new CommandRegistry());
    expect(host.tools.map((entry) => (entry as CapturedTool).name).sort()).toEqual(
      ALL_TOOLS.filter((name) => ![
        BIO_ADD_TOOL,
        BIO_OPEN_TOOL,
        BIO_SEQUENCE_TOOL,
      ].includes(name)).sort(),
    );
    for (const tool of host.tools as CapturedTool[]) {
      expect(() => assertSupportedJsonSchema(tool.output.schema)).not.toThrow();
      expect(tool.output.schema.type).toBe("object");
      expect(tool.output.schema.additionalProperties).toBe(false);
    }
    const measure = toolNamed(host, BIO_MEASURE_TOOL);
    expect(measure.description).toContain("qscore");
    expect(measure.description).toContain("bio_open");
    expect(measure.description).toContain("does not change the view");
    const align = toolNamed(host, BIO_ALIGN_TOOL);
    expect(align.description).toContain("us-align");
    expect(align.description).toContain("RMSD");
  });

  test("degrades with a warning when the host has no tool registry", () => {
    const host = fakeHost({ tools: false });
    const dispose = registerAnalysisTools(host.ctx, new CommandRegistry());
    expect(typeof dispose).toBe("function");
    expect(host.tools).toHaveLength(0);
    expect(host.warnings.join("\n")).toContain("no tool registry");
    expect(host.warnings.join("\n")).toContain("bio_measure");
    expect(host.warnings.join("\n")).toContain("bio_align");
  });
});

describe("command route registration", () => {
  test("registers the poll and result routes as siblings of the open route", () => {
    const host = fakeHost();
    registerCommandRoutes(host.ctx, new CommandRegistry());
    expect(host.routes.map((route) => route.path).sort()).toEqual(
      [COMMAND_ROUTE_PATH, RESULT_ROUTE_PATH].sort(),
    );
    for (const route of host.routes) {
      expect(route.kind).toBe("prefix");
      expect(typeof route.handler).toBe("function");
    }
    // The poll hold must stay below the tool budget, or a command could be
    // picked up too late for the engine to finish inside it.
    expect(COMMAND_HOLD_MS).toBeLessThan(COMMAND_WAIT_MS);
  });

  test("degrades with a warning when the host has no web server", () => {
    const host = fakeHost({ webServer: false });
    const dispose = registerCommandRoutes(host.ctx, new CommandRegistry());
    expect(typeof dispose).toBe("function");
    expect(host.routes).toHaveLength(0);
    expect(host.warnings.join("\n")).toContain("no web server");
  });

  test("returns a disposer that removes both routes", () => {
    const host = fakeHost();
    const dispose = registerCommandRoutes(host.ctx, new CommandRegistry());
    dispose();
    expect(host.removed).toEqual([RESULT_ROUTE_PATH, COMMAND_ROUTE_PATH]);
  });
});

describe("command route round trip", () => {
  function routed() {
    const host = fakeHost();
    const registry = new CommandRegistry();
    registerCommandRoutes(host.ctx, registry);
    return {
      host,
      registry,
      poll: routeHandler(host, COMMAND_ROUTE_PATH),
      result: routeHandler(host, RESULT_ROUTE_PATH),
    };
  }

  test("delivers one command and resolves the waiting tool call from its result POST", async () => {
    const { registry, poll, result: post } = routed();
    const pending = registry.request(
      "s1",
      { kind: "measure", metric: "qscore", labels: ["1abc.pdb", "map.mrc"] },
      { signal: new AbortController().signal, timeoutMs: 2_000 },
    );

    const polled = fakeResponse();
    await poll(fakeRequest(`${COMMAND_ROUTE_PATH}?sessionId=s1`), polled);
    expect(polled.status).toBe(200);
    expect(polled.headers?.["content-type"]).toBe("application/json; charset=utf-8");
    const command = JSON.parse(polled.body ?? "").value.command as { id: string };
    expect(command).toMatchObject({ kind: "measure", metric: "qscore", labels: ["1abc.pdb", "map.mrc"] });

    const answered = fakeResponse();
    await post(
      fakeRequest(
        RESULT_ROUTE_PATH,
        "POST",
        JSON.stringify({
          sessionId: "s1",
          result: { id: command.id, ok: true, payload: { objects: [], values: { qScoreMean: 0.71 } } },
        }),
      ),
      answered,
    );
    expect(answered.status).toBe(200);
    expect(JSON.parse(answered.body ?? "")).toEqual({ ok: true, value: { accepted: true } });

    const settled = await pending;
    expect(settled.ok).toBe(true);
    expect(registry.pendingCount()).toBe(0);
  });

  test("answers a result for an unknown or already-settled id with accepted:false", async () => {
    const { result: post } = routed();
    const res = fakeResponse();
    await post(
      fakeRequest(
        RESULT_ROUTE_PATH,
        "POST",
        JSON.stringify({ sessionId: "s1", result: { id: "command-404", ok: true, payload: {} } }),
      ),
      res,
    );
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body ?? "")).toEqual({ ok: true, value: { accepted: false } });
  });

  test("rejects a malformed body with 400 bad-request", async () => {
    const { result: post } = routed();
    for (const body of ["not json", JSON.stringify({ sessionId: "s1", result: { id: "x", ok: true } })]) {
      const res = fakeResponse();
      await post(fakeRequest(RESULT_ROUTE_PATH, "POST", body), res);
      expect(res.status).toBe(400);
      expect(JSON.parse(res.body ?? "").error.code).toBe("bad-request");
    }
  });

  test("answers both routes without a connection service, method-first", async () => {
    // No fence runs before the method check any more: the handler is only
    // reached for an admitted request, so the first thing it reads is the verb.
    const host = fakeHost();
    const registry = new CommandRegistry();
    registerCommandRoutes(host.ctx, registry);

    // The poll is GET-only, so a POST is refused on the verb.
    const wrongPoll = fakeResponse();
    await routeHandler(host, COMMAND_ROUTE_PATH)(fakeRequest(COMMAND_ROUTE_PATH, "POST"), wrongPoll);
    expect(wrongPoll.status).toBe(405);

    // The result route takes the verb but not an empty body.
    const emptyResult = fakeResponse();
    await routeHandler(host, RESULT_ROUTE_PATH)(fakeRequest(RESULT_ROUTE_PATH, "POST"), emptyResult);
    expect(emptyResult.status).toBe(400);

    expect(host.readServices).not.toContain("connection");
  });

  test("rejects the wrong method and a deeper path", async () => {
    const { poll, result: post } = routed();
    const wrongPoll = fakeResponse();
    await poll(fakeRequest(`${COMMAND_ROUTE_PATH}?sessionId=s1`, "POST"), wrongPoll);
    expect(wrongPoll.status).toBe(405);

    const wrongResult = fakeResponse();
    await post(fakeRequest(RESULT_ROUTE_PATH, "GET"), wrongResult);
    expect(wrongResult.status).toBe(405);

    const deeper = fakeResponse();
    await poll(fakeRequest(`${COMMAND_ROUTE_PATH}/anything?sessionId=s1`), deeper);
    expect(deeper.status).toBe(404);
  });

  test("requires sessionId on the poll and frees the waiter on hang-up", async () => {
    const { registry, poll } = routed();
    const missing = fakeResponse();
    await poll(fakeRequest(COMMAND_ROUTE_PATH), missing);
    expect(missing.status).toBe(400);

    const pending = fakeResponse();
    const parked = poll(fakeRequest(`${COMMAND_ROUTE_PATH}?sessionId=s1`), pending);
    expect(registry.hasWaiter("s1")).toBe(true);
    pending.fireClose();
    await parked;
    expect(registry.hasWaiter("s1")).toBe(false);
    expect(pending.status).toBeUndefined();
    expect(pending.body).toBeUndefined();
  });
});

// ── the plugin entry ────────────────────────────────────────────────────────

describe("apply", () => {
  test("waits for the host services instead of racing their provider", () => {
    // The real host ordering, and the defect this pins: our plugin activates
    // BEFORE `webServer`/`tools` are provided, so a `ctx.get` at apply() time
    // returns undefined. Reading them then made both registrations take their
    // degrade-to-a-no-op path while the plugin still looked mounted — the route
    // answered the server's generic 404 and nothing failed loudly.
    const host = fakeHost({
      providerLate: true,
      inject: "manual",
    });
    apply(host.ctx);

    // Nothing may happen at apply() time except asking for the services.
    expect(host.events).toEqual(["inject:webServer,tools"]);
    expect(host.tools).toHaveLength(0);
    expect(host.routes).toHaveLength(0);
    expect(host.effects).toHaveLength(0);
    expect(host.warnings).toEqual([]);
    // A future edit that drops a dependency must be caught right here.
    expect(host.injectDeps).toEqual([["webServer", "tools"]]);

    // The provider comes up: both register, through the injected callback.
    host.provideServices();
    expect(host.tools).toHaveLength(ALL_TOOLS.length);
    expect(host.tools.map((entry) => (entry as CapturedTool).name).sort()).toEqual(
      ALL_TOOLS,
    );
    expect(bioOpen(host).name).toBe(BIO_OPEN_TOOL);
    expect(bioAdd(host).name).toBe(BIO_ADD_TOOL);
    expect(host.routes.map((route) => route.path).sort()).toEqual(
      ALL_ROUTES,
    );
    expect(host.routes[0]?.path).toBe(OPEN_ROUTE_PATH);
    expect(typeof host.routes[0]?.handler).toBe("function");
    expect(host.effects).toHaveLength(1);
    // No degradation warning: the services were there when it mattered.
    expect(host.warnings).toEqual([]);
  });

  test("registers immediately when the services are already up", () => {
    const host = fakeHost({ providerLate: true });
    apply(host.ctx);

    expect(host.tools).toHaveLength(ALL_TOOLS.length);
    expect(host.routes).toHaveLength(ALL_ROUTES.length);
    expect(host.effects).toHaveLength(1);
    expect(host.injectDeps).toEqual([["webServer", "tools"]]);
  });

  test("mounts without registering when the host never provides the services", () => {
    // A stripped-down host: the injected callback never runs, so the tool and
    // the route simply never exist — no throw, no half-registered state.
    const host = fakeHost({ providerLate: true, inject: "never" });
    expect(() => {
      apply(host.ctx);
    }).not.toThrow();

    expect(host.tools).toHaveLength(0);
    expect(host.routes).toHaveLength(0);
    expect(host.effects).toHaveLength(0);
    expect(host.warnings).toEqual([]);
    expect(host.injectDeps).toEqual([["webServer", "tools"]]);
    expect(host.infos.join("\n")).toContain("dsh-bioviewer");
  });

  test("registers the tool and the route inside one effect and disposes both", () => {
    const host = fakeHost({ providerLate: true });
    apply(host.ctx);

    expect(host.effects).toHaveLength(1);
    expect(host.tools).toHaveLength(ALL_TOOLS.length);
    expect(host.routes).toHaveLength(ALL_ROUTES.length);
    expect(host.infos.join("\n")).toContain("dsh-bioviewer");

    host.effects[0]?.();
    // Routes go first (write, file, ls, result, command, open), then the tools
    // (crosslinks, docking, morph, fit, interactions, analyze, align, measure,
    // sequence, add, open): the reverse of the registration order.
    expect(host.unregistered).toEqual([
      "bio_crosslinks",
      "bio_docking",
      "bio_morph",
      "bio_fit",
      "bio_interactions",
      "bio_analyze",
      "bio_align",
      "bio_measure",
      "bio_sequence",
      "bio_add",
      "bio_open",
    ]);
    expect(host.removed).toEqual([
      WRITE_ROUTE_PATH,
      FILE_ROUTE_PATH,
      LS_ROUTE_PATH,
      RESULT_ROUTE_PATH,
      COMMAND_ROUTE_PATH,
      OPEN_ROUTE_PATH,
    ]);
    // Unload must be idempotent: a second teardown must not double-dispose.
    host.effects[0]?.();
    expect(host.unregistered).toEqual([
      "bio_crosslinks",
      "bio_docking",
      "bio_morph",
      "bio_fit",
      "bio_interactions",
      "bio_analyze",
      "bio_align",
      "bio_measure",
      "bio_sequence",
      "bio_add",
      "bio_open",
    ]);
  });

  test("degrades per registration if a service is unreadable when it runs", () => {
    // Defensive, not the normal path: `ctx.inject` guarantees both services by
    // the time the callback runs, so this only covers the case where one is
    // unreadable anyway. The point is that it degrades (one warning, a no-op
    // disposer) instead of throwing out of apply() and taking the other half
    // down with it. Each `register*` is also covered directly above.
    const host = fakeHost({ providerLate: true, tools: false, webServer: false });
    expect(() => {
      apply(host.ctx);
    }).not.toThrow();
    expect(host.tools).toHaveLength(0);
    expect(host.routes).toHaveLength(0);
    expect(host.effects).toHaveLength(1);
    // One warning per registration: two tools, three route groups.
    expect(host.warnings).toHaveLength(5);
  });

  test("releases every parked poll on unload", async () => {
    const host = fakeHost({ providerLate: true });
    apply(host.ctx);
    const handler = routeHandler(host);
    const res = fakeResponse();
    const pending = handler(fakeRequest(`${OPEN_ROUTE_PATH}?sessionId=s1`), res);

    host.effects[0]?.();
    await pending;
    // The poll answers null instead of holding the response past the unload.
    expect(JSON.parse(res.body ?? "")).toEqual({ ok: true, value: { request: null } });
  });
});
