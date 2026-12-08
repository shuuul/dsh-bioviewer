/**
 * Resolve one of **this plugin's own** host routes to an absolute URL.
 *
 * `ctx.betterSidebar.hostRouteUrl()` only knows better-sidebar's own `/sidebar/*`
 * routes, so it cannot help with ours (`/bioviewer/open`). The rule it
 * implements still applies, and this is the same rule:
 *
 * - the route is always written **without a leading slash**, because a leading
 *   slash pins the request to the origin root and drops any sub-path the GUI is
 *   served under;
 * - the base is the **page's** base, *not* the shell's injected
 *   `__DSH_TRANSPORT__.streamBaseUrl`.
 *
 * The second half is not a preference, it is a correctness rule, and getting it
 * backwards fails only inside the desktop shell. Read out of
 * `dsh-better-sidebar` 0.33 (`lib/client.js`, `hostHttpBase()`): "The desktop
 * shell makes those two different — page `dsh-app://app/`, injected
 * `streamBaseUrl` = the Host's `http://127.0.0.1:<port>`. HTTP must stay on the
 * page: the shell's `protocol.handle` forwards every non-static `dsh-app://app`
 * path to the Host same-origin … while the Host's plugin routes answer no
 * `Access-Control-Allow-*` headers, so a cross-origin `fetch` [is blocked]".
 *
 * That is exactly what happened here: resolving `bioviewer/open` against
 * `streamBaseUrl` produced `http://127.0.0.1:<port>/bioviewer/open` from a
 * `dsh-app://app` page, the browser blocked it with "no
 * 'Access-Control-Allow-Origin' header", and the loop died silently — the host
 * reported that no client had ever polled, while the file viewers (which go
 * through better-sidebar's own resolver) kept working.
 */

/** The transport hint the desktop shell injects before the shell bundle runs. */
interface DshTransport {
  readonly streamBaseUrl?: unknown;
}

/**
 * The base every plugin-owned route resolves against.
 *
 * @param doc - document to read `baseURI` from; defaults to the live one.
 * @returns an absolute base URL, or `undefined` when there is nothing to use.
 */
export function transportBase(doc: Document | undefined = globalThis.document): string | undefined {
  // Page first: see this module's header. `streamBaseUrl` is the *stream* origin
  // (SSE/websocket to the Host) and is a different origin inside the desktop
  // shell, so it may only be a last resort for a caller without a document.
  const pageBase = doc?.baseURI;
  if (typeof pageBase === "string" && pageBase !== "") return pageBase;
  const transport = (globalThis as { __DSH_TRANSPORT__?: DshTransport }).__DSH_TRANSPORT__;
  if (typeof transport?.streamBaseUrl === "string" && transport.streamBaseUrl !== "") {
    return transport.streamBaseUrl;
  }
  return globalThis.location?.href;
}

/**
 * Absolute URL for one of this plugin's host routes.
 *
 * @param route - route without a leading slash, e.g. `bioviewer/open`.
 * @param doc - document to read the base from; defaults to the live one.
 * @throws when no base is available at all (no DOM, no location).
 */
export function pluginRouteUrl(route: string, doc?: Document): string {
  const base = transportBase(doc);
  if (base === undefined) throw new Error("dsh-bioviewer: no base URL available to resolve a host route");
  return new URL(route.replace(/^\/+/, ""), base).toString();
}
