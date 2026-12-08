import { describe, expect, test } from "bun:test";
import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createDshFileProvider } from "../src/client/file-provider";
import { FILE_ROUTE_PATH, LS_ROUTE_PATH, registerFsRoutes } from "../src/host/fs-route";

interface CapturedRoute {
  path: string;
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
}

function makeFakeRes() {
  let status = 200;
  let body: string | Buffer = "";
  return {
    headersSent: false,
    writeHead(code: number) {
      status = code;
      this.headersSent = true;
    },
    end(chunk?: string | Buffer) {
      body = chunk ?? "";
    },
    destroy() {},
    once() {},
    get status() {
      return status;
    },
    get body() {
      return body;
    },
  };
}

function makeFakeReq(url: string, method = "GET"): IncomingMessage {
  return { url, method, headers: {} } as unknown as IncomingMessage;
}

describe("host fs routes (ctx.fs)", () => {
  test("lists directories and streams bytes through ctx.fs with auth fencing", async () => {
    const routes: CapturedRoute[] = [];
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

    let rejectAuth: 403 | undefined;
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
        if (key === "connection") return { requestRejection: () => rejectAuth };
        if (key === "fs") return fakeFs;
        if (key === "sessions") return { get: (id: string) => (id === "s1" ? { header: { cwd: "/work/sim" } } : undefined) };
        return undefined;
      },
    } as unknown as Context;

    const dispose = registerFsRoutes(ctx);
    const lsRoute = routes.find((r) => r.path === LS_ROUTE_PATH)!;
    const fileRoute = routes.find((r) => r.path === FILE_ROUTE_PATH)!;

    // Auth fence rejects first.
    rejectAuth = 403;
    const denied = makeFakeRes();
    await lsRoute.handler(makeFakeReq(`${LS_ROUTE_PATH}?sessionId=s1`), denied as unknown as ServerResponse);
    expect(denied.status).toBe(403);
    rejectAuth = undefined;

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

    dispose();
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
