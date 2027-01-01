/**
 * Save MolStudio exports into the DSH workspace.
 *
 * The host route writes through `ctx.fs.writeBytes`, so a sandboxed or remote
 * DSH backend keeps its own containment rules instead of the browser falling
 * back to a local download. The filename is resolved in the session working
 * directory; the host picks a numbered name if the file already exists.
 *
 * @module dsh-bioviewer/client/save-file
 */
import type { SaveFile } from "@molstudio/react";
import { pluginRouteUrl } from "./transport";

/** Relative host route (no leading slash, contract 6). */
export const WRITE_ROUTE = "bioviewer/write";

export interface DshSaveFileOptions {
  readonly sessionId: string;
  readonly routeUrl?: (route: string) => string;
  readonly fetchImpl?: typeof fetch;
  /** Optional observer for a successful save (the workspace file may refresh independently). */
  readonly onSaved?: (value: { readonly path: string; readonly filename: string }) => void;
}

/** Build a `saveFile` prop that posts export bytes to the host write route. */
export function createDshSaveFile(options: DshSaveFileOptions): SaveFile {
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const routeUrl = options.routeUrl ?? pluginRouteUrl;
  return async (file, filename) => {
    const url = new URL(routeUrl(WRITE_ROUTE));
    url.searchParams.set("sessionId", options.sessionId);
    url.searchParams.set("filename", filename);

    const response = await doFetch(url.toString(), {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": file.type === "" ? "application/octet-stream" : file.type },
      body: file,
    });
    const body = (await response.json().catch(() => null)) as {
      ok?: unknown;
      value?: { path?: string; filename?: string };
      error?: { code?: string; message?: string };
    } | null;
    if (!response.ok || body?.ok !== true) {
      const detail = body?.error?.message ?? `HTTP ${response.status}`;
      const code = body?.error?.code === undefined ? "" : ` [${body.error.code}]`;
      throw new Error(`dsh-bioviewer: saving "${filename}" to the DSH workspace failed${code} — ${detail}`);
    }
    const saved = {
      path: body.value?.path ?? filename,
      filename: body.value?.filename ?? filename,
    };
    options.onSaved?.(saved);
    // A file tree may refresh from the host watcher; this line still gives the
    // developer a deterministic record of the exact numbered name chosen.
    console.info(`[dsh-bioviewer] saved ${saved.filename} to ${saved.path}`);
  };
}
