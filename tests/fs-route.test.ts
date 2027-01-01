import { describe, expect, test } from "bun:test";
import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import { PassThrough, Readable } from "node:stream";
import { gunzipSync, gzipSync } from "node:zlib";
import { createDshFileProvider } from "../src/client/file-provider";
import {
  FILE_GZIP_MIN_BYTES,
  FILE_ROUTE_PATH,
  LS_ROUTE_PATH,
  WRITE_ROUTE_PATH,
  registerFsRoutes,
} from "../src/host/fs-route";

interface CapturedRoute {
  path: string;
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
}

class FakeRes extends PassThrough {
  headersSent = false;
  status = 200;
  headers: Record<string, string> = {};
  private readonly chunks: Buffer[] = [];

  constructor() {
    super();
    this.on("data", (chunk: Buffer | string) => {
      this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
  }

  writeHead(code: number, responseHeaders?: Record<string, string>) {
    this.status = code;
    this.headers = responseHeaders ? { ...responseHeaders } : {};
    this.headersSent = true;
    return this;
  }

  get body(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

function makeFakeRes(): FakeRes {
  return new FakeRes();
}

function makeFakeReq(url: string, method = "GET", headers: Record<string, string> = {}): IncomingMessage {
  return { url, method, headers } as unknown as IncomingMessage;
}

function makePostReq(url: string, body: Uint8Array): IncomingMessage {
  const req = Readable.from([Buffer.from(body)]) as unknown as IncomingMessage;
  Object.assign(req, { url, method: "POST", headers: { "content-type": "application/octet-stream" } });
  return req;
}

describe("host fs routes (ctx.fs)", () => {
  test("lists directories and streams bytes through ctx.fs", async () => {
    const routes: CapturedRoute[] = [];
    const readKeys: string[] = [];
    const fakeFs = {
      async resolve(path: string, opts?: { cwd?: string }) {
        const resolved = path === "." ? (opts?.cwd ?? "/work") : path.startsWith("/") ? path : `${opts?.cwd ?? "/work"}/${path}`;
        return { targetKey: resolved, path: resolved };
      },
      processPath(target: { path: string }) {
        return target.path;
      },
      async listDir(target: { path: string }) {
        return [
          { name: "md", type: "directory", target: { path: `${target.path}/md` } },
          { name: "1cbs.pdb", type: "file", size: 128, target: { path: `${target.path}/1cbs.pdb` } },
        ];
      },
      async readBytes(target: { path: string }) {
        if (target.path.endsWith("huge.xtc")) {
          const err = new Error("too large") as Error & { code: string };
          err.code = "FS_TOO_LARGE";
          throw err;
        }
        return new TextEncoder().encode("ATOM 1\n");
      },
    };

    const ctx = {
      logger: { warn: () => {} },
      get(key: string) {
        readKeys.push(key);
        if (key === "webServer") {
          return {
            register(route: CapturedRoute) {
              routes.push(route);
              return () => {};
            },
          };
        }
        if (key === "fs") return fakeFs;
        if (key === "sessions") return { get: (id: string) => (id === "s1" ? { header: { cwd: "/work/sim" } } : undefined) };
        return undefined;
      },
    } as unknown as Context;

    const dispose = registerFsRoutes(ctx);
    const lsRoute = routes.find((r) => r.path === LS_ROUTE_PATH)!;
    const fileRoute = routes.find((r) => r.path === FILE_ROUTE_PATH)!;

    // Directory listing resolves against session cwd.
    const lsRes = makeFakeRes();
    await lsRoute.handler(makeFakeReq(`${LS_ROUTE_PATH}?sessionId=s1`), lsRes as unknown as ServerResponse);
    expect(lsRes.status).toBe(200);
    const parsed = JSON.parse(String(lsRes.body)) as { ok: boolean; value: { cwd: string; parent: string; entries: unknown[] } };
    expect(parsed.ok).toBe(true);
    expect(parsed.value.cwd).toBe("/work/sim");
    expect(parsed.value.parent).toBe("/work");
    expect(parsed.value.entries).toHaveLength(2);

    // File read returns raw bytes.
    const fileRes = makeFakeRes();
    await fileRoute.handler(makeFakeReq(`${FILE_ROUTE_PATH}?sessionId=s1&path=1cbs.pdb`), fileRes as unknown as ServerResponse);
    expect(fileRes.status).toBe(200);
    expect(Buffer.from(fileRes.body).toString("utf8")).toBe("ATOM 1\n");

    // FS_TOO_LARGE maps to 413.
    const bigRes = makeFakeRes();
    await fileRoute.handler(makeFakeReq(`${FILE_ROUTE_PATH}?sessionId=s1&path=huge.xtc`), bigRes as unknown as ServerResponse);
    expect(bigRes.status).toBe(413);

    // Admission is the host webserver's job: it authorizes a route before the
    // handler runs and 0.3.0 deleted `connection.requestRejection()`, so these
    // routes must never consult the connection service.
    expect(readKeys).not.toContain("connection");

    dispose();
  });

  test("streams HTTP gzip for >=16 KiB uncompressed files and skips .gz or tiny files", async () => {
    const routes: CapturedRoute[] = [];
    const bigRaw = Buffer.alloc(FILE_GZIP_MIN_BYTES * 2, 0x41);
    const bigGz = gzipSync(bigRaw);
    const tinyRaw = Buffer.from("ATOM 1\n");
    const fakeFs = {
      async resolve(path: string) {
        return { targetKey: path, path };
      },
      processPath(target: { path: string }) {
        return target.path;
      },
      async listDir() {
        return [];
      },
      async readBytes(target: { path: string }) {
        if (target.path.endsWith(".gz")) return new Uint8Array(bigGz);
        if (target.path.endsWith("big.cif")) return new Uint8Array(bigRaw);
        return new Uint8Array(tinyRaw);
      },
    };
    const ctx = {
      logger: { warn: () => {} },
      get(key: string) {
        if (key === "webServer") {
          return {
            register(route: CapturedRoute) {
              routes.push(route);
              return () => {};
            },
          };
        }
        if (key === "fs") return fakeFs;
        return undefined;
      },
    } as unknown as Context;

    const dispose = registerFsRoutes(ctx);
    const fileRoute = routes.find((r) => r.path === FILE_ROUTE_PATH)!;

    // Large uncompressed file with Accept-Encoding: gzip streams gzipped bytes.
    const gzRes = makeFakeRes();
    await fileRoute.handler(
      makeFakeReq(`${FILE_ROUTE_PATH}?sessionId=s1&path=/work/big.cif`, "GET", {
        "accept-encoding": "gzip, deflate",
      }),
      gzRes as unknown as ServerResponse,
    );
    expect(gzRes.status).toBe(200);
    expect(gzRes.headers["content-encoding"]).toBe("gzip");
    expect(gzRes.headers["vary"]).toBe("accept-encoding");
    expect(gzRes.body.byteLength).toBeLessThan(bigRaw.byteLength);
    expect(gunzipSync(gzRes.body)).toEqual(bigRaw);

    // Already-compressed .gz file is never double-compressed.
    const passthroughRes = makeFakeRes();
    await fileRoute.handler(
      makeFakeReq(`${FILE_ROUTE_PATH}?sessionId=s1&path=/work/big.cif.gz`, "GET", {
        "accept-encoding": "gzip",
      }),
      passthroughRes as unknown as ServerResponse,
    );
    expect(passthroughRes.status).toBe(200);
    expect(passthroughRes.headers["content-encoding"]).toBeUndefined();
    expect(passthroughRes.body).toEqual(bigGz);

    // Tiny file stays uncompressed even when client accepts gzip.
    const tinyRes = makeFakeRes();
    await fileRoute.handler(
      makeFakeReq(`${FILE_ROUTE_PATH}?sessionId=s1&path=/work/tiny.pdb`, "GET", {
        "accept-encoding": "gzip",
      }),
      tinyRes as unknown as ServerResponse,
    );
    expect(tinyRes.status).toBe(200);
    expect(tinyRes.headers["content-encoding"]).toBeUndefined();
    expect(tinyRes.body).toEqual(tinyRaw);

    dispose();
  });

  test("writes exports into the session cwd, numbers collisions, and rejects bad input", async () => {
    const routes: CapturedRoute[] = [];
    const writes: Array<{
      path: string;
      bytes: number[];
      expected: unknown;
      sandboxPolicy: unknown;
    }> = [];
    const policyRequests: unknown[] = [];
    const existing = new Set(["/work/sim/report.mvsj"]);
    const fakeFs = {
      sandboxMode: "workspace-write",
      async resolve(path: string, opts?: { cwd?: string }) {
        const resolved = path.startsWith("/") ? path : `${opts?.cwd ?? "/work"}/${path}`;
        return { targetKey: resolved, path: resolved };
      },
      processPath(target: { path: string }) {
        return target.path;
      },
      async listDir() {
        return [];
      },
      async writeBytes(
        target: { path: string },
        data: Uint8Array,
        expected?: unknown,
        _signal?: AbortSignal,
        sandboxPolicy?: unknown,
      ) {
        if (existing.has(target.path)) {
          const err = new Error("exists") as Error & { code: string };
          err.code = "FS_NOT_OBSERVED";
          throw err;
        }
        existing.add(target.path);
        writes.push({ path: target.path, bytes: [...data], expected, sandboxPolicy });
        return { operation: "create", version: 1 };
      },
    };
    const ctx = {
      logger: { warn: () => {} },
      get(key: string) {
        if (key === "webServer") {
          return {
            register(route: CapturedRoute) {
              routes.push(route);
              return () => {};
            },
          };
        }
        if (key === "fs") return fakeFs;
        if (key === "sessions") return { get: (id: string) => (id === "s1" ? { id: "s1", header: { cwd: "/work/sim" } } : undefined) };
        if (key === "sandboxPolicy") {
          return {
            resolve: (request: unknown) => {
              policyRequests.push(request);
              return {
                mode: "workspace-write",
                workspaceRoot: "/work/sim",
                additionalWritableRoots: ["/shared"],
                sessionId: "s1",
              };
            },
          };
        }
        return undefined;
      },
    } as unknown as Context;
    const dispose = registerFsRoutes(ctx);
    const writeRoute = routes.find((route) => route.path === WRITE_ROUTE_PATH)!;

    const res = makeFakeRes();
    await writeRoute.handler(
      makePostReq(`${WRITE_ROUTE_PATH}?sessionId=s1&filename=report.mvsj`, new Uint8Array([65, 66])),
      res as unknown as ServerResponse,
    );
    expect(res.status).toBe(200);
    expect(JSON.parse(String(res.body))).toMatchObject({
      ok: true,
      value: { path: "/work/sim/report (1).mvsj", filename: "report (1).mvsj", bytes: 2, operation: "create" },
    });
    expect(writes).toEqual([
      {
        path: "/work/sim/report (1).mvsj",
        bytes: [65, 66],
        expected: { kind: "createIfAbsent" },
        sandboxPolicy: {
          mode: "workspace-write",
          workspaceRoot: "/work/sim",
          additionalWritableRoots: ["/shared"],
          sessionId: "s1",
        },
      },
    ]);
    expect(policyRequests).toEqual([{ session: { id: "s1", header: { cwd: "/work/sim" } } }]);

    const traversal = makeFakeRes();
    await writeRoute.handler(
      makePostReq(`${WRITE_ROUTE_PATH}?sessionId=s1&filename=..%2Fescape.txt`, new Uint8Array([1])),
      traversal as unknown as ServerResponse,
    );
    expect(traversal.status).toBe(400);
    expect(writes).toHaveLength(1);

    const get = makeFakeRes();
    await writeRoute.handler(
      makeFakeReq(`${WRITE_ROUTE_PATH}?sessionId=s1&filename=report.mvsj`, "GET"),
      get as unknown as ServerResponse,
    );
    expect(get.status).toBe(405);

    dispose();
  });

  test("maps fs denials to 403 and fails closed without the sandbox policy service", async () => {
    const cases = [
      { hasPolicy: true, code: "FS_SANDBOX_DENIED", status: 403, errorCode: "FS_SANDBOX_DENIED" },
      { hasPolicy: true, code: "FS_PERMISSION_DENIED", status: 403, errorCode: "FS_PERMISSION_DENIED" },
      { hasPolicy: false, code: "", status: 503, errorCode: "unavailable" },
    ];
    for (const entry of cases) {
      const routes: CapturedRoute[] = [];
      const fakeFs = {
        sandboxMode: "workspace-write",
        async resolve(path: string) {
          return { path };
        },
        processPath(target: { path: string }) {
          return target.path;
        },
        async writeBytes() {
          const err = new Error("denied") as Error & { code: string };
          err.code = entry.code;
          throw err;
        },
      };
      const ctx = {
        logger: { warn: () => {} },
        get(key: string) {
          if (key === "webServer") {
            return {
              register(route: CapturedRoute) {
                routes.push(route);
                return () => {};
              },
            };
          }
          if (key === "fs") return fakeFs;
          if (key === "sessions") return { get: () => ({ id: "s1", header: { cwd: "/work" } }) };
          if (key === "sandboxPolicy" && entry.hasPolicy) {
            return { resolve: () => ({ mode: "workspace-write", workspaceRoot: "/work" }) };
          }
          return undefined;
        },
      } as unknown as Context;
      const dispose = registerFsRoutes(ctx);
      const writeRoute = routes.find((route) => route.path === WRITE_ROUTE_PATH)!;
      const res = makeFakeRes();
      await writeRoute.handler(
        makePostReq(`${WRITE_ROUTE_PATH}?sessionId=s1&filename=report.mvsj`, new Uint8Array([1])),
        res as unknown as ServerResponse,
      );
      expect(res.status).toBe(entry.status);
      expect(JSON.parse(String(res.body))).toMatchObject({ ok: false, error: { code: entry.errorCode } });
      dispose();
    }
  });
});

describe("createDshFileProvider", () => {
  test("calls bioviewer/ls and bioviewer/file via relative route resolver", async () => {
    const calls: string[] = [];
    const provider = createDshFileProvider({
      sessionId: "s1",
      label: "DSH",
      routeUrl: (route) => `http://localhost:8080/sub/${route}`,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url.includes("bioviewer/ls")) {
          return new Response(
            JSON.stringify({ ok: true, value: { cwd: "/work", parent: null, entries: [{ name: "a.pdb", path: "/work/a.pdb", kind: "file" }] } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(new Uint8Array([65, 66]), { status: 200 });
      }) as typeof fetch,
    });

    const listing = await provider.listDir("/work");
    expect(listing.cwd).toBe("/work");
    expect(listing.entries).toHaveLength(1);
    const bytes = await provider.readFile("/work/a.pdb");
    expect(Array.from(bytes)).toEqual([65, 66]);
    expect(calls[0]).toContain("/sub/bioviewer/ls?sessionId=s1");
    expect(calls[1]).toContain("/sub/bioviewer/file?sessionId=s1");
  });
});
