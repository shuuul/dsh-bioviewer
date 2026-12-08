/**
 * Client half of dsh-bioviewer.
 *
 * It is a pure **consumer** of the third-party `dsh-better-sidebar` service: it
 * registers one file viewer per biomolecular format, the single MolStudio
 * workspace tab, and a file action, and owns no state of its own. Everything the host needs is in the descriptors.
 *
 * Two host behaviours shape the design, both read out of the installed
 * `dsh-better-sidebar@0.28.2` rather than assumed:
 *
 * 1. `matchFileViewer` compares a descriptor's `exts` against `extOf(path)`,
 *    which is the **last** dot segment (`src/client/paths.ts`). A `.gz` file's
 *    extension is therefore literally `gz`, so a `"pdb.gz"` entry can never
 *    match. Compressed files are routed by a separate sniff-only catch-all
 *    (`exts: []` + `detect`), which the host consults only after it has head
 *    bytes for a binary file (guide §5.4).
 * 2. With `fetchStrategy: 'custom'` the host never reads the file itself: it
 *    calls our `load(path, scope, signal)` and renders the component with the
 *    resolved value. That single fetch point is what makes the host's automatic
 *    reload after a successful `write`/`edit` work, and it is where the
 *    `AbortSignal` arrives.
 *
 * @module dsh-bioviewer/client
 */
import { createElement, type ReactNode } from "react";
import type { Context } from "@deepseek-ai/cordis";
// Type-only: pulls in the `ctx.betterSidebar` module augmentation without
// creating a runtime dependency on the plugin (see the guide §2.1/§2.3).
import type {} from "dsh-better-sidebar/client/service";
import studioStyles from "@molstudio/react/styles.css";
import noticeStyles from "./notices.css";

import { classifyTrajectoryFile, pairTrajectoryFiles } from "@molstudio/core";
import { BIO_FORMATS, detectBioFile, type BioFormat } from "../shared/formats";
import { createDshFileProvider } from "./file-provider";
import { startAgentCommands } from "./agent-commands";
import {
  ensureWorkspace,
  openPayloadInWorkspace,
  startAgentOpens,
  STRUCTURE_TAB_ID,
  WORKSPACE_TAB_ID,
} from "./agent-opens";
import { fetchBioBytes } from "./bytes";
import { parseCmmMarkerSets } from "./cmm";
import { formatLabel, t } from "./copy";
import { BioFileView, StructureTabView } from "./file-view";
import { BioViewerMarkIcon } from "./icons";
import { activeLocale } from "./locale";
import type { BioViewerPayload, MarkersPayload, TrajectoryPayload, ViewerPayload } from "./payload";
import { BioWorkspace } from "./workspace";
import { commandStudioFor } from "./workspaces";

/**
 * No hard service dependency: better-sidebar is an *optional* peer, so the
 * plugin must activate (and stay quiet) on a host that does not have it.
 * {@link apply} waits for the service with `ctx.inject` instead, which starts
 * registration the moment the service appears and never blocks this plugin.
 */
export const inject: readonly string[] = [];

/** Every viewer id is namespaced; better-sidebar throws on a duplicate id. */
const ID_PREFIX = "dsh-bioviewer";
/** Descriptor ids that must stay unique across the whole registry. */
const GZIP_VIEWER_ID = `${ID_PREFIX}:gzip`;
/** Above the built-ins (markdown/html = 0, code = -100) so our sniff gets a turn first. */
const GZIP_VIEWER_PRIORITY = 10;

/**
 * Id of the style element this module owns.
 *
 * It must stay distinct from every other style element the plugin injects
 * (`./notices.css` has its own), because both use the same "create it if it is
 * not there yet" pattern and a shared id would make whichever runs second
 * silently inject nothing. `tests/style-ids.test.ts` pins the uniqueness.
 */
const STYLE_ELEMENT_ID = "dsh-bioviewer-core-styles";

/**
 * Mints the per-tab id for the structure tab. Tab ids only have to be unique
 * within one session's sidebar state, so a monotonic counter is enough; it never
 * needs to survive a reload (a reopened tab gets a fresh id).
 */
let structureTabSeq = 0;

/**
 * Inline the stylesheets this plugin needs. The bundle is one script with no
 * asset route, so CSS travels as a string and is injected from inside the module
 * body — and it is injected from `apply()` rather than at module scope so the
 * disposer below is tied to the plugin fiber (module-scope injection runs at
 * materialization, before any fiber exists, and could never be removed).
 *
 * @returns a disposer that removes the element, but only if we created it.
 */
function injectStyles(): () => void {
  if (typeof document === "undefined") return () => {};
  const css = `${studioStyles}\n${noticeStyles}`;
  const existing = document.getElementById(STYLE_ELEMENT_ID);
  if (existing !== null) {
    existing.textContent = css;
    return () => {};
  }
  const element = document.createElement("style");
  element.id = STYLE_ELEMENT_ID;
  element.dataset["dshBioviewer"] = "";
  element.textContent = css;
  document.head.append(element);
  return () => {
    element.remove();
  };
}

/** The last path segment, for a tab/object title. */
function baseName(path: string): string {
  const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return at === -1 ? path : path.slice(at + 1);
}

/**
 * Resolve a better-sidebar host route.
 *
 * A leading slash would pin the request to the origin root and break reverse
 * proxies that mount the GUI under a sub-path, so the route is always relative.
 * `hostRouteUrl` is the supported resolver (guide §6); the `document.baseURI`
 * fallback only matters on a better-sidebar too old to have it.
 */
function routeResolver(ctx: Context): (route: string) => string {
  const service = ctx.betterSidebar;
  if (typeof service?.hostRouteUrl === "function") return (route) => service.hostRouteUrl(route);
  return (route) => new URL(route.replace(/^\/+/, ""), document.baseURI).toString();
}

/** Read one file's raw bytes through the host's media route. */
function readBytes(
  ctx: Context,
  path: string,
  scope: { sessionId: string; cwd?: string },
  signal?: AbortSignal,
): Promise<{ bytes: Uint8Array; gzip: boolean }> {
  return fetchBioBytes({
    routeUrl: routeResolver(ctx),
    sessionId: scope.sessionId,
    path,
    ...(scope.cwd === undefined ? {} : { cwd: scope.cwd }),
    ...(signal === undefined ? {} : { signal }),
  });
}

/** The parent directory of a POSIX or Windows path, or `""` when none. */
function parentDirOf(path: string): string {
  const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (at <= 0) return at === 0 ? "/" : "";
  return path.slice(0, at);
}

/**
 * Auto-pair a clicked MD coordinate file with a sibling topology/structure in
 * the same directory using `GET bioviewer/ls` (`ctx.fs.listDir`) and
 * `@molstudio/core`'s `pairTrajectoryFiles`.
 */
async function loadTrajectoryPayload(
  ctx: Context,
  path: string,
  scope: { sessionId: string; cwd?: string },
  signal?: AbortSignal,
): Promise<TrajectoryPayload> {
  const coordName = baseName(path);
  const coordInfo = classifyTrajectoryFile(coordName);
  if (coordInfo === null || coordInfo.role !== "coordinates") {
    throw new Error(`dsh-bioviewer: "${coordName}" is not a supported MD coordinate trajectory.`);
  }
  const provider = createDshFileProvider({ sessionId: scope.sessionId });
  const dir = parentDirOf(path);
  const listing = await provider.listDir(dir === "" ? scope.cwd : dir, signal);
  const siblingModels = listing.entries.filter((entry) => {
    if (entry.kind !== "file" || entry.path === path) return false;
    try {
      const info = classifyTrajectoryFile(entry.name);
      return info?.role === "model";
    } catch {
      return false;
    }
  });
  const paired = pairTrajectoryFiles([{ name: coordName, path }, ...siblingModels]);
  const match = paired.pairs.find((pair) => pair.coordinates.path === path);
  if (match === undefined) {
    throw new Error(
      `dsh-bioviewer: "${coordName}" requires a matching topology or structure file (.psf, .prmtop, .gro, .pdb) in the same folder, or open it from the workspace "+" -> Load trajectory dialog.`,
    );
  }
  const [modelBytes, coordBytes] = await Promise.all([
    readBytes(ctx, match.model.path, scope, signal),
    readBytes(ctx, path, scope, signal),
  ]);
  const decoder = new TextDecoder();
  return {
    kind: "trajectory",
    path,
    title: detectBioFile(path)?.baseName ?? coordName,
    model: {
      label: match.model.name,
      format: match.modelFormat,
      data: match.modelIsBinary ? modelBytes.bytes : decoder.decode(modelBytes.bytes),
    },
    coordinates: {
      label: coordName,
      format: match.coordinatesFormat,
      data: match.coordinatesIsBinary ? coordBytes.bytes : decoder.decode(coordBytes.bytes),
    },
    gzip: modelBytes.gzip || coordBytes.gzip,
  };
}

/** Read one bio file and hand it to the Mol* viewer. */
async function loadBioPayload(
  ctx: Context,
  fallback: BioFormat,
  path: string,
  scope: { sessionId: string; cwd?: string },
  signal?: AbortSignal,
): Promise<BioViewerPayload> {
  const detected = detectBioFile(path);
  const format = detected?.format ?? fallback;
  const { bytes, gzip } = await readBytes(ctx, path, scope, signal);
  return { kind: "bytes", path, title: detected?.baseName ?? baseName(path), format, bytes, gzip };
}

/**
 * Read one marker model.
 *
 * Parsing happens here rather than in the component so a malformed `.cmm` fails
 * through the host's normal error path, and so the payload stays plain data.
 * The parsed sets go to MolStudio's own `loadMarkers`, which draws them as
 * spheres and tubes beside whatever else is loaded — the point of a marker
 * model is to sit over a map, not to replace it.
 */
async function loadMarkerPayload(
  ctx: Context,
  path: string,
  scope: { sessionId: string; cwd?: string },
  signal?: AbortSignal,
): Promise<MarkersPayload> {
  const { bytes, gzip } = await readBytes(ctx, path, scope, signal);
  const title = detectBioFile(path)?.baseName ?? baseName(path);
  return {
    kind: "markers",
    path,
    title,
    sets: parseCmmMarkerSets(new TextDecoder().decode(bytes), title),
    gzip,
  };
}

/**
 * True when `head` really starts a gzip stream. A `.gz` name whose bytes are
 * not gzip is left to the text viewer instead of failing inside the decoder.
 */
function looksGzipped(head: Uint8Array): boolean {
  return head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b;
}

/** The row fields a file action is handed (`FileActionRow` in better-sidebar). */
interface BioFileActionRow {
  readonly path: string;
  readonly root: string | undefined;
  readonly sessionId?: string;
  readonly isDir: boolean;
}

/** What the action's `run` is handed: the row plus the host's error strip. */
interface BioFileActionContext extends BioFileActionRow {
  readonly fail: (message: string) => void;
}

/**
 * Register something that can fail on its own.
 *
 * better-sidebar is an optional peer at `>=0.30.0`: a descriptor field a newer
 * version added, or a service method that throws, would otherwise abort
 * `registerAll` at whatever point it was called. `ctx.effect` does not isolate
 * that — the throw propagates — so one bad registration would silently drop
 * every registration after it.
 */
function guarded(label: string, run: () => () => void): () => void {
  try {
    return run();
  } catch (error) {
    console.warn(`[dsh-bioviewer] ${label} failed to register`, error);
    return () => {};
  }
}

/**
 * The two long-poll loops, registered before anything cosmetic.
 *
 * They are what `bio_open` / `bio_add` / `bio_measure` / `bio_align` wait on: a
 * session with no loop queues forever and every analysis answers `no-client`,
 * while the viewers keep rendering and every test keeps passing. Registering
 * them first makes a broken tab or file-action descriptor cost the UI, not the
 * tools.
 */
function registerAgentLoops(ctx: Context): void {
  ctx.effect(
    () =>
      startAgentOpens({
        getSessionId: () => ctx.betterSidebar.getSnapshot().sessionId,
        subscribeSession: (listener) => ctx.betterSidebar.subscribeState(listener),
        sink: ctx.betterSidebar,
        readFile: (path, signal) => {
          const sessionId = ctx.betterSidebar.getSnapshot().sessionId;
          if (sessionId === undefined) throw new Error("dsh-bioviewer: no session is mounted");
          return readBytes(ctx, path, { sessionId }, signal);
        },
        onError: (error) => {
          console.warn("[dsh-bioviewer] the agent-open poll failed", error);
        },
      }),
    "dsh-bioviewer: agent opens",
  );

  // Receive `bio_measure` / `bio_align` commands from the host half and post
  // their numbers back. Same long poll as the open loop plus a result POST; the
  // labels are resolved against the active workspace tab first (what the user is
  // looking at), then the newest per-file studio, so a command measures the
  // canvas the reader sees.
  ctx.effect(
    () =>
      startAgentCommands({
        getSessionId: () => ctx.betterSidebar.getSnapshot().sessionId,
        subscribeSession: (listener) => ctx.betterSidebar.subscribeState(listener),
        getStudio: (sessionId) => commandStudioFor(sessionId),
        onError: (error) => {
          console.warn("[dsh-bioviewer] the agent-command poll failed", error);
        },
      }),
    "dsh-bioviewer: agent commands",
  );
}

/**
 * Add "Open in BioViewer workspace" to the file tree's row menu.
 *
 * This is the explicit way to put a file into the workspace's MolStudio tabs. A
 * file-tree **click** deliberately keeps its per-file viewer: that descriptor's
 * `load()` is what the host re-runs after a successful model write (AGENTS
 * contract 1), and routing clicks into the workspace would silently drop it.
 *
 * `registerFileAction` is a better-sidebar 0.31+ feature and the package is an
 * optional peer (this repo supports >=0.30.0), so an older service degrades to
 * "no action" — a warning, never a throw that would take the viewers down.
 * The action stays out of the row's hover slot (`row: false`): it is a
 * menu item, not a button on every file.
 */
function registerBioFileAction(ctx: Context): () => void {
  const register = ctx.betterSidebar.registerFileAction;
  if (typeof register !== "function") {
    console.warn(
      "[dsh-bioviewer] this better-sidebar does not expose registerFileAction; the \"open in workspace\" action is disabled",
    );
    return () => {};
  }

  return register({
    id: `${ID_PREFIX}:open-in-workspace`,
    label: () => t(activeLocale(), "action.openInWorkspace"),
    icon: (size: number) => createElement(BioViewerMarkIcon, { size }),
    order: 50,
    row: false,
    // Extension check only: `when` runs on every row render, so it must stay
    // cheap and side-effect free. A compressed bio file is claimed here too —
    // this path fetches and inflates the bytes itself instead of asking the
    // host to match a viewer.
    when: (row: BioFileActionRow) => row.isDir !== true && detectBioFile(row.path) !== undefined,
    run: async (context: BioFileActionContext): Promise<void> => {
      const detected = detectBioFile(context.path);
      if (detected === undefined) {
        context.fail(t(activeLocale(), "action.unsupported"));
        return;
      }
      // Prefer the row's own session; the snapshot is the fallback for a host
      // that does not hand one over.
      let sessionId = context.sessionId;
      if (sessionId === undefined) {
        try {
          sessionId = ctx.betterSidebar.getSnapshot().sessionId;
        } catch {
          sessionId = undefined;
        }
      }
      if (sessionId === undefined) {
        context.fail(t(activeLocale(), "action.noSession"));
        return;
      }
      // The row carries an absolute path, so `cwd` only has to be the tree's
      // root for the host's relative-path validation.
      const root = context.root;
      const scope = root === undefined || root === "" ? { sessionId } : { sessionId, cwd: root };
      // Mount the workspace first: a failed fetch then leaves no half-open tab,
      // and a workspace that never mounts reports that instead of a read error.
      const workspace = await ensureWorkspace(ctx.betterSidebar, sessionId);
      if (workspace === undefined) {
        context.fail(t(activeLocale(), "action.workspaceUnavailable"));
        return;
      }
      const title = detected.baseName;
      try {
        let payload: ViewerPayload;
        if (detected.format.kind === "trajectory") {
          payload = await loadTrajectoryPayload(ctx, context.path, scope);
        } else {
          const { bytes, gzip } = await readBytes(ctx, context.path, scope);
          payload =
            detected.format.kind === "markers"
              ? {
                  kind: "markers",
                  path: context.path,
                  title,
                  sets: parseCmmMarkerSets(new TextDecoder().decode(bytes), title),
                  gzip,
                }
              : {
                  kind: "bytes",
                  path: context.path,
                  title,
                  format: detected.format,
                  bytes,
                  gzip,
                };
        }
        await openPayloadInWorkspace(workspace, payload, title);
      } catch (error) {
        context.fail(error instanceof Error ? error.message : String(error));
      }
    },
  });
}

/** Register the viewers, the compressed-file sniffer, the workspace and the action. */
function registerAll(ctx: Context): void {
  ctx.effect(
    () => guarded("the stylesheet", () => injectStyles()),
    "dsh-bioviewer: viewer styles",
  );

  // The loops go first (see `registerAgentLoops`) and only when the service can
  // actually serve them: both read the sidebar snapshot and subscribe to it, so
  // a better-sidebar older than those two methods degrades to "no agent
  // requests" — while the viewers below still render files.
  if (
    typeof ctx.betterSidebar.getSnapshot !== "function" ||
    typeof ctx.betterSidebar.subscribeState !== "function"
  ) {
    console.warn(
      "[dsh-bioviewer] this better-sidebar does not expose the sidebar snapshot; agent-triggered tools are disabled",
    );
  } else {
    registerAgentLoops(ctx);
  }

  for (const format of BIO_FORMATS) {
    // Marker models (`.cmm`) take the same path as everything else now: parsed
    // into MolStudio's `MarkerSet` and drawn by `loadMarkers`. Only the loader
    // differs, because a marker model is data for a shape node rather than a
    // structure or a volume.
    const markers = format.kind === "markers";
    const trajectory = format.kind === "trajectory";

    ctx.effect(
      () =>
        ctx.betterSidebar.registerFileViewer({
          id: `${ID_PREFIX}:${format.id}`,
          title: () => formatLabel(activeLocale(), format.id, format.label),
          icon: (size: number) => createElement(BioViewerMarkIcon, { size }),
          exts: format.exts,
          fetchStrategy: "custom",
          load: (path, scope, signal) =>
            markers
              ? loadMarkerPayload(ctx, path, scope, signal)
              : trajectory
                ? loadTrajectoryPayload(ctx, path, scope, signal)
                : loadBioPayload(ctx, format, path, scope, signal),
          // Every payload variant carries a `kind`, so one component serves all
          // of them and `BioViewer` narrows the union.
          component: ({ customData, path, scope }) =>
            createElement(BioFileView, {
              payload: customData as ViewerPayload | undefined,
              path,
              sessionId: scope.sessionId,
            }),
        }),
      `dsh-bioviewer: ${format.id} viewer`,
    );
  }

  // Sniff-only catch-all for compressed bio files. `exts: []` makes the host
  // treat it as a pure sniffer: it yields while no head bytes exist (so it never
  // blind-claims every `.gz` in the workspace) and is only consulted on the
  // binary re-match, where `detect` sees the magic bytes.
  ctx.effect(
    () =>
      ctx.betterSidebar.registerFileViewer({
        id: GZIP_VIEWER_ID,
        title: () => t(activeLocale(), "tab.gzip"),
        icon: (size: number) => createElement(BioViewerMarkIcon, { size }),
        exts: [],
        priority: GZIP_VIEWER_PRIORITY,
        fetchStrategy: "custom",
        detect: (path, head) => {
          const detected = detectBioFile(path);
          return detected !== undefined && detected.gzip && looksGzipped(head);
        },
        load: (path, scope, signal) => {
          const format = detectBioFile(path)?.format;
          if (format === undefined) throw new Error(`dsh-bioviewer: unsupported file "${path}"`);
          return format.kind === "markers"
            ? loadMarkerPayload(ctx, path, scope, signal)
            : format.kind === "trajectory"
              ? loadTrajectoryPayload(ctx, path, scope, signal)
              : loadBioPayload(ctx, format, path, scope, signal);
        },
        component: ({ customData, path, scope }) =>
          createElement(BioFileView, {
            payload: customData as ViewerPayload | undefined,
            path,
            sessionId: scope.sessionId,
          }),
      }),
    "dsh-bioviewer: compressed viewer",
  );


  // The one surface that holds N objects: `<StudioWorkspace>`, whose own tab bar
  // is the multi-tab surface (spec 012). `single` keeps exactly one per session,
  // so `bio_open` always addresses the same workspace; the tab is created by an
  // open request too, never only from the + menu.
  ctx.effect(
    () =>
      guarded("the workspace tab", () =>
        ctx.betterSidebar.registerTab({
          id: WORKSPACE_TAB_ID,
          title: () => t(activeLocale(), "tab.workspace"),
          description: () => t(activeLocale(), "tab.workspaceDescription"),
          icon: (size: number) => createElement(BioViewerMarkIcon, { size }),
          order: 44,
          single: true,
          component: ({ scope }): ReactNode =>
            createElement(BioWorkspace, { sessionId: scope.sessionId }),
        }),
      ),
    "dsh-bioviewer: workspace tab",
  );

  // File-tree entry point for the workspace. A file-tree *click* keeps opening a
  // per-file viewer (contract 1: the host re-runs that descriptor's `load()`
  // after a model write); this action is the explicit way to push a file into
  // the workspace's MolStudio tabs instead.
  ctx.effect(
    () => guarded("the row action", () => registerBioFileAction(ctx)),
    "dsh-bioviewer: file action",
  );

  // Where an agent-opened database structure lands. It is `hidden` because it is
  // only ever opened programmatically, and it declares `createTab` because the
  // native surface otherwise focuses an existing tab of the same type — which
  // would make a second structure replace the first instead of opening beside it.
  ctx.effect(
    () =>
      guarded("the structure tab", () =>
        ctx.betterSidebar.registerTab({
          id: STRUCTURE_TAB_ID,
          title: () => t(activeLocale(), "tab.structure"),
          icon: (size: number) => createElement(BioViewerMarkIcon, { size }),
          hidden: true,
          createTab: () => {
            structureTabSeq += 1;
            return {
              tab: {
                id: `${STRUCTURE_TAB_ID}:${structureTabSeq}`,
                type: STRUCTURE_TAB_ID,
                title: t(activeLocale(), "tab.structure"),
              },
            };
          },
          component: ({ tab, scope }): ReactNode =>
            createElement(StructureTabView, { path: tab.path, sessionId: scope.sessionId }),
        }),
      ),
    "dsh-bioviewer: structure tab",
  );
}

/**
 * Entry point of the client half.
 *
 * @param ctx - the client cordis context.
 */
export function apply(ctx: Context): void {
  // `ctx.inject` waits for the service on a child fiber: registration starts as
  // soon as better-sidebar is up (order-independent), and a host without it
  // simply activates this plugin and registers nothing.
  ctx.inject(["betterSidebar"], (scoped) => {
    // Last line of defence: a throw here would surface as a failed activation of
    // the whole plugin, taking the viewers down with the part that broke.
    try {
      registerAll(scoped);
    } catch (error) {
      console.warn("[dsh-bioviewer] registration stopped early", error);
    }
  });
}
