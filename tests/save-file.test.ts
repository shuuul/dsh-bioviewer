import { describe, expect, test } from "bun:test";
import { createDshSaveFile } from "../src/client/save-file";

describe("createDshSaveFile", () => {
  test("posts the blob to the write route with the session and filename", async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const saved: Array<{ path: string; filename: string }> = [];
    const save = createDshSaveFile({
      sessionId: "s1",
      routeUrl: (route) => `http://localhost/sub/${route}`,
      onSaved: (value) => saved.push(value),
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({ url: String(input), init });
        return new Response(
          JSON.stringify({
            ok: true,
            value: { path: "/work/sim/map (1).mrc", filename: "map (1).mrc" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch,
    });

    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    await save(blob, "map.mrc");
    const url = new URL(requests[0]!.url);
    expect(url.pathname).toBe("/sub/bioviewer/write");
    expect(url.searchParams.get("sessionId")).toBe("s1");
    expect(url.searchParams.get("filename")).toBe("map.mrc");
    expect(requests[0]?.init?.method).toBe("POST");
    expect(requests[0]?.init?.body).toBe(blob);
    const headers = requests[0]?.init?.headers as Record<string, string> | undefined;
    expect(headers?.["content-type"]).toBe("image/png");
    expect(saved).toEqual([{ path: "/work/sim/map (1).mrc", filename: "map (1).mrc" }]);
  });

  test("surfaces the host error envelope as a readable rejection", async () => {
    const save = createDshSaveFile({
      sessionId: "s1",
      routeUrl: (route) => `http://localhost/${route}`,
      fetchImpl: (async () => new Response(
        JSON.stringify({ ok: false, error: { code: "FS_ACCESS_DENIED", message: "read-only workspace" } }),
        { status: 403, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch,
    });
    await expect(save(new Blob(["x"]), "out.mvsj")).rejects.toThrow(
      /saving "out.mvsj" to the DSH workspace failed \[FS_ACCESS_DENIED\] — read-only workspace/,
    );
  });
});
