/**
 * Client-side `HostFileProvider` adapter backed by our fenced `GET bioviewer/ls`
 * and `GET bioviewer/file` host routes (`ctx.fs`).
 *
 * Passed to `<StudioWorkspace fileProvider={...} />` and `<Studio fileProvider={...} />`
 * so users can switch between Server (DSH workspace) and Local browser files inside
 * MolStudio's file browser and trajectory loader dialogs.
 *
 * @module dsh-bioviewer/client/file-provider
 */
import type { HostFileProvider, HostFsListing } from "@molstudio/react";
import { pluginRouteUrl } from "./transport";

/** Relative host routes (no leading slash, contract 6). */
export const LS_ROUTE = "bioviewer/ls";
export const FILE_ROUTE = "bioviewer/file";

export interface DshFileProviderOptions {
  readonly sessionId: string;
  readonly label?: string;
  readonly routeUrl?: (route: string) => string;
  readonly fetchImpl?: typeof fetch;
}

export function createDshFileProvider(options: DshFileProviderOptions): HostFileProvider {
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const routeUrl = options.routeUrl ?? pluginRouteUrl;

  return {
    ...(options.label === undefined ? {} : { label: options.label }),
    async listDir(path?: string, signal?: AbortSignal): Promise<HostFsListing> {
      const url = new URL(routeUrl(LS_ROUTE));
      url.searchParams.set("sessionId", options.sessionId);
      if (path !== undefined && path !== "") url.searchParams.set("path", path);

      const response = await doFetch(url.toString(), {
        method: "GET",
        credentials: "same-origin",
        headers: { accept: "application/json" },
        ...(signal === undefined ? {} : { signal }),
      });
      const body = (await response.json().catch(() => null)) as {
        ok?: unknown;
        value?: HostFsListing;
        error?: { message?: string };
      } | null;
      if (!response.ok || body?.ok !== true || !body.value) {
        const message = body?.error?.message ?? `HTTP ${response.status}`;
        throw new Error(`dsh-bioviewer: listing directory failed — ${message}`);
      }
      return body.value;
    },

    async readFile(path: string, signal?: AbortSignal): Promise<Uint8Array> {
      const url = new URL(routeUrl(FILE_ROUTE));
      url.searchParams.set("sessionId", options.sessionId);
      url.searchParams.set("path", path);

      const response = await doFetch(url.toString(), {
        method: "GET",
        credentials: "same-origin",
        ...(signal === undefined ? {} : { signal }),
      });
      if (!response.ok) {
        let detail = "";
        try {
          const parsed = (await response.json()) as { error?: { message?: string } };
          detail = parsed.error?.message ?? "";
        } catch {
          // Fall back to status only when body is not JSON.
        }
        throw new Error(
          `dsh-bioviewer: reading "${path}" failed: HTTP ${response.status}` +
            (detail === "" ? "" : ` — ${detail}`),
        );
      }
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}
