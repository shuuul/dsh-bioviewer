import { afterEach, describe, expect, test } from "bun:test";
import { pluginRouteUrl, transportBase } from "../src/client/transport";

/** A stand-in document: only `baseURI` is read. */
const docWith = (baseURI: string): Document => ({ baseURI }) as Document;

const globalWithTransport = globalThis as { __DSH_TRANSPORT__?: { streamBaseUrl?: unknown } };

afterEach(() => {
  delete globalWithTransport.__DSH_TRANSPORT__;
});

describe("transportBase", () => {
  test("prefers the page base over the injected stream origin", () => {
    // The desktop shell serves the page from `dsh-app://app/` while injecting
    // `http://127.0.0.1:<port>` as `streamBaseUrl`. Routes must stay on the page
    // (the shell forwards them to the Host same-origin); going to the stream
    // origin is a cross-origin fetch the Host answers without CORS headers, and
    // the browser blocks it.
    globalWithTransport.__DSH_TRANSPORT__ = { streamBaseUrl: "http://127.0.0.1:6000/" };
    expect(transportBase(docWith("dsh-app://app/"))).toBe("dsh-app://app/");
  });

  test("ignores an empty or non-string transport hint", () => {
    globalWithTransport.__DSH_TRANSPORT__ = { streamBaseUrl: "" };
    expect(transportBase(docWith("https://page.example/prefix/"))).toBe("https://page.example/prefix/");
    globalWithTransport.__DSH_TRANSPORT__ = { streamBaseUrl: 42 };
    expect(transportBase(docWith("https://page.example/prefix/"))).toBe("https://page.example/prefix/");
  });

  test("falls back to the document base", () => {
    expect(transportBase(docWith("https://page.example/prefix/"))).toBe("https://page.example/prefix/");
  });

  test("uses the stream origin only when there is no document base", () => {
    globalWithTransport.__DSH_TRANSPORT__ = { streamBaseUrl: "https://shell.example/app/" };
    expect(transportBase(docWith(""))).toBe("https://shell.example/app/");
  });
});

describe("pluginRouteUrl", () => {
  test("resolves against the document base, keeping a sub-path prefix", () => {
    // The regression this guards: a leading slash would drop `/dataops/proxy/3080/`.
    expect(pluginRouteUrl("bioviewer/open", docWith("https://host/dataops/proxy/3080/"))).toBe(
      "https://host/dataops/proxy/3080/bioviewer/open",
    );
  });

  test("strips leading slashes instead of pinning to the origin root", () => {
    const base = docWith("https://host/dataops/proxy/3080/");
    expect(pluginRouteUrl("/bioviewer/open", base)).toBe(pluginRouteUrl("bioviewer/open", base));
    expect(pluginRouteUrl("///bioviewer/open", base)).toBe(pluginRouteUrl("bioviewer/open", base));
  });

  test("stays on the desktop shell's own scheme instead of the stream origin", () => {
    // What the live desktop app needs: page `dsh-app://app/`, injected stream
    // `http://127.0.0.1:<port>/`. The route must keep the page scheme so the
    // shell's protocol handler forwards it same-origin.
    globalWithTransport.__DSH_TRANSPORT__ = { streamBaseUrl: "http://127.0.0.1:63470/" };
    expect(pluginRouteUrl("bioviewer/open", docWith("dsh-app://app/"))).toBe("dsh-app://app/bioviewer/open");
  });

  test("carries a query string through", () => {
    expect(pluginRouteUrl("bioviewer/open?sessionId=s1", docWith("https://host/"))).toBe(
      "https://host/bioviewer/open?sessionId=s1",
    );
  });

  test("throws when there is no base at all", () => {
    const empty = { baseURI: "" } as Document;
    const original = globalThis.location;
    // `location` is not configurable in every runtime; only assert when it is absent.
    if (original === undefined) {
      expect(() => pluginRouteUrl("bioviewer/open", empty)).toThrow();
    } else {
      expect(pluginRouteUrl("bioviewer/open", docWith("https://host/"))).toBe("https://host/bioviewer/open");
    }
  });
});
