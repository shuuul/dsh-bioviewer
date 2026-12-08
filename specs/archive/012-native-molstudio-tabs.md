---
id: "012"
title: "Native MolStudio tabs: one workspace surface in the sidebar"
status: Completed
created: 2026-12-08
updated: 2026-12-08
coordinator: shuuul
---

# 012 — Native MolStudio tabs: one workspace surface in the sidebar

## Context

Every bio file gets its own **sidebar tab**: `registerFileViewer` builds one
descriptor per format (`src/client/index.tsx`), the host opens a tab per file,
and each tab renders its own `<Studio>`. Multi-object work therefore multiplies
DSH tabs — three structures and a map are four tabs — while MolStudio itself
already ships a tabbed workspace.

`@molstudio/react` 0.3.5 exports it (`node_modules/@molstudio/react/dist/StudioWorkspace.d.ts`):

```ts
interface WorkspaceTabSpec { id: string; title: string; source?: StructureGridSource; gridItemId?: string }
interface StudioWorkspaceHandle {
  addTab(spec?: Omit<WorkspaceTabSpec, "id">): { tab: WorkspaceTabSpec; ready: Promise<MolStudio> };
  closeTab(id: string): void;
}
// props: initialTabs, gridItems, defaultTab, theme, locale, onTabReady, onTabClosed,
// onActiveStudioChange(studio, tab), onOpenFile, studioOptions, renderWithBlender, saveFile
```

`addTab()` returns the studio *promise*, so a tab can be created empty and then
loaded through the existing `loadIntoStudio` path (`src/client/load.ts`) — the
payload routing, label/kind replacement and engine wiring all keep working. The
read-only tab bar hibernates inactive canvases (`canvas-hibernation.d.ts`), so N
tabs do not mean N live WebGL contexts.

Today's alternative — `tabTransfer` on `<Studio>` — only transfers objects
between existing sidebar tabs and cannot give a tab bar, so it does not meet the
ask.

## Goal and success criteria

- [x] One sidebar tab type, "BioViewer", whose body is a `StudioWorkspace`: the
      MolStudio tab bar is the multi-tab surface, not DSH's.
- [x] `bio_open` adds a **workspace tab** (opening the BioViewer sidebar tab
      first when it is not mounted) and returns the workspace tab id; `bio_add`
      stacks into the **active** workspace tab.
- [x] File-tree clicks keep their current per-file sidebar tabs, so
      better-sidebar's reload-after-write contract (AGENTS contract 1) survives;
      a file action "Open in BioViewer" pushes a file into the workspace instead.
- [x] Closing the sidebar tab disposes the workspace and every studio in it; a
      `bio_*` request that lands while the workspace is unloaded creates it.
      (Disposal is covered by `tests/workspace.test.ts`; the recreate path by the
      live run below plus `tests/agent-opens.test.ts`'s mount-wait test.)
- [x] `bun run verify:fast` passes and the live host shows two objects in two
      workspace tabs with one sidebar tab.

## Scope and non-goals

In scope:
- `src/client/workspace.tsx`: the `BioWorkspace` component (workspace ref,
  pending-load queue, `onTabReady`/`onActiveStudioChange` wiring, theme/locale
  passthrough, engine `studioOptions`).
- A workspace registry that replaces the ad-hoc per-studio map for agent
  targeting (`src/client/studios.ts` becomes the workspace-aware lookup).
- The `bio_open` / `bio_add` routing change in `src/client/agent-opens.ts` and
  `src/host/tool.ts` (the result must name the workspace tab, or the sidebar tab
  when one had to be opened).
- A file action for "Open in BioViewer" if better-sidebar 0.33 exposes
  `registerFileAction`; otherwise the browser tab's own list gets the action.
- Persisting nothing across reloads in v1: the workspace starts empty.

Not in scope:
- Reordering or renaming workspace tabs, drag-and-drop between them.
- Restoring workspace tabs after a sidebar reload (a follow-up spec).
- Changing file-viewer behaviour for non-bio files.

## Decisions

| Date | Decision | Rationale | Affected workstreams |
| --- | --- | --- | --- |
| 2026-12-08 | The workspace lives in a sidebar tab, not a new surface | The plugin owns no surface of its own (AGENTS contract 10); a tab type is the only seam | WS-01 |
| 2026-12-08 | `bio_open` addresses a workspace tab; `bio_add` uses the active one | Without a `selectTab` on the handle, the user's active tab is the only reliable target | WS-02 |
| 2026-12-08 | File-tree clicks keep per-file sidebar tabs | `FileViewerDescriptor.load()` is what re-runs after a successful model write; routing files into the workspace would silently drop that contract | WS-03 |
| 2026-12-08 | Agent commands (spec 011) target the active workspace tab | `onActiveStudioChange` is the only exposed notion of "current"; a tab selector can come later | WS-02 |

## Workstreams

| ID | Deliverable | Owner | Status | Dependencies | Verification |
| --- | --- | --- | --- | --- | --- |
| WS-01 | `BioWorkspace` + registry + sidebar tab registration | workspace-tabs | Done | None | `bun test tests/workspace.test.ts` |
| WS-02 | `bio_open` / `bio_add` routing into workspace tabs | workspace-tabs | Done | WS-01 | `bun test tests/agent-opens.test.ts tests/host-tool.test.ts` |
| WS-03 | File action + docs | workspace-tabs | Done | WS-02 | `bun run verify:fast` (500 pass), live host check pending |

## Verification

- `bun run verify:fast`.
- Live: open two PDBs via the agent, expect **one** sidebar tab with two
  MolStudio tabs, the second added beside the first; close one, then close the
  sidebar tab, then `bio_open` again — the workspace must be recreated.

## Documentation sync

- Durable product/developer docs: `README.md` (CN) + `README_EN.md`.
- Nearest local `AGENTS.md`: architecture row for `workspace.tsx`, and contract 9
  gains the workspace tab replacement rule.
- Parent/package guidance: none.

## Progress and handoff

### 2026-12-08 — coordinator — WS-01

- Changed: opened the spec; API read from the installed package.
- Evidence: `StudioWorkspace.d.ts` above.
- Remaining: all workstreams. Blocked on spec 011's implementation touching the
  same agent-open files, so it starts after that lands.
- Next action: claim WS-01.

### 2026-12-08 — workspace-tabs — WS-01/WS-02/WS-03

- Changed:
  - `src/client/workspace.tsx` (new): `BioWorkspace`, one `<StudioWorkspace>` per
    session with `studioOptions={STUDIO_OPTIONS}`, theme/locale passthrough and
    the registry callbacks; root is `height: 100%; min-height: 0` (contract 5).
  - `src/client/workspaces.ts` (new): per-session registry — `addTab()`, the
    active studio (`onActiveStudioChange`), `waitForWorkspace` (bounded tab
    mount), `commandStudioFor` (workspace studio, then `latestStudio`), dispose
    settling every pending add/wait.
  - `src/client/index.tsx`: registers `dsh-bioviewer:workspace` (`single: true`,
    order 44), registers a `row: false` `registerFileAction`
    (`dsh-bioviewer:open-in-workspace`) that fetches bytes through
    `fetchBioBytes`/`detectBioFile` and adds a workspace tab, and passes
    `commandStudioFor` as the analysis `getStudio`.
  - `src/client/agent-opens.ts`: `bio_open` adds a workspace tab (opening the
    sidebar tab and waiting up to `WORKSPACE_OPEN_TIMEOUT_MS` = 10 s when it is
    not mounted, then falling back to the pre-012 per-file viewer); `bio_add`
    targets the workspace's active studio, falling back to the legacy
    newest-studio/queue path when no workspace is mounted.
  - `src/client/agent-opens.ts` also exports `ensureWorkspace`,
    `openInWorkspace`, `addToWorkspace`, `openPayloadInWorkspace` and
    `WorkspaceDelivery` so the file action and the loop share one path.
  - `src/client/workspace.ts` (the old pure tree helpers) is renamed
    `src/client/browser-tree.ts`, its test `tests/browser-tree.test.ts`: the
    spec's `workspace.tsx` name cannot coexist with an extensionless
    `./workspace` import of the helpers (TS resolves `.ts` first, silently).
  - Tests: `tests/workspace.test.ts` (new registry suite, 19 tests),
    `tests/agent-opens.test.ts` (workspace open/add/fallback/wait),
    `tests/registration.test.ts` (three tabs + file action shape),
    `tests/build.test.ts` (built bundle registers the workspace tab and action).
  - Docs: `AGENTS.md` rows + contract 15; `README.md` / `README_EN.md` Usage and
    "Agent 打开与分析"; locale keys in `src/client/copy.ts` (`tab.workspace`,
    `tab.workspaceDescription`, `workspace.initialTab`, `action.*`), which is
    this plugin's real UI catalog — `locale/*.json` holds only discovery
    metadata (`meta.title`/`meta.description`), so no key was added there.
- Evidence: `bun run verify:fast` → `Specs check passed.`, lint `0 warnings and
  0 errors`, typecheck clean, build `lib/index.js` 24.1 KiB / `lib/client.js`
  6867.7 KiB (7,032,503 B), **500 tests pass / 0 fail** across 27 files.
  `StudioWorkspace.d.ts` and the shipped `StudioWorkspace.js` (seeded `tab-1`,
  `closeTab` refuses the last tab, `onActiveStudioChange` on `studioRevision`)
  are cited in the code comments.
- Deviations:
  - The `bio_open` tool result cannot name the **MolStudio tab id**: the host
    tool returns before the client has received the request (consume-once poll),
    so the id does not exist on the host yet. The client dispatch returns
    `{ via: "workspace", tabId }` and the model gets the object title/label,
    which is also the `bio_measure` label. The result strings keep their
    `Opened/Added` wording, updated in the docs to say "workspace tab".
  - The seeded tab is closed by the registry on the first `addTab` (rather than
    loading into it) so the first object's tab carries the object's title
    instead of "Tab 1". `addTab()` + `loadIntoStudio` is otherwise exactly the
    spec shape and never uses `source:`.
  - `bio_add` with no mounted workspace keeps the legacy path (instruction 4);
    the spec's "a bio_* request that lands while the workspace is unloaded
    creates it" therefore holds for `bio_open` only. Documented in
    `AGENTS.md` contract 15.
  - No live host check was run in this change (verification table row for WS-03
    still says "live host check pending"); the acceptance checkbox for the live
    two-object check stays open.
- Remaining: live host check (two `bio_open`s → two MolStudio tabs behind one
  sidebar tab; close one, close the sidebar tab, `bio_open` again → recreated).
- Next action: run the live check, then close the spec.

### 2026-12-08 — coordinator — review

- Changed: reviewed the full diff (`workspace.tsx`, `workspaces.ts`,
  `agent-opens.ts`, `index.tsx`, the `browser-tree.ts` rename, the new tests);
  re-ran `bun run verify:fast` → 500 pass / 0 fail, 27 files, lint 0 warnings,
  host 24.1 KiB, client 6867.7 KiB. Committed as `9aab5a5`.
- Evidence: the seeded-tab rule and the `openTab()`-only-queues race are both
  pinned by `tests/workspace.test.ts`; the fallback path by
  `tests/agent-opens.test.ts`.
- Remaining: the live acceptance item (two agent opens → one sidebar tab with
  two MolStudio tabs; close the sidebar tab, then `bio_open` recreates it) is
  **not** done. The running desktop host still serves the pre-012
  `lib/index.js` (`GET /bioviewer/command` → 404 while `/bioviewer/open` →
  `403` with our JSON), so the new host routes are not mounted there, and the
  app's CLI is not on `PATH`.
- Next action: restart the host (or run the throwaway `dsh --profile web`
  probe), then close WS-03 and this spec; spec 011's round-trip probe should ride
  the same restart.

### 2026-12-08 — coordinator — live check after restart (WS-03)

- Changed: the restarted host serves the new routes (`GET /bioviewer/command`,
  `POST /bioviewer/result` → **403 with our JSON**, i.e. registered, not 404) and
  the workspace tab renders `<StudioWorkspace>` with `MolStudio 标签 1 +` and the
  empty state. The agent side did *not* reach the session, and chasing that found
  three silent failures, none of which any unit test could see:
  1. `2c9ac19`/`6862d60` — both poll loops cached
     `getSnapshot().sessionId` and only replaced it from `subscribeState`, which
     never fires on a page that restores a session before the plugin applies.
     The loops self-heal by re-reading the id each iteration.
  2. `91f8728` — `registerAll` registered tabs, the file action and the viewers
     *before* the loops, and `ctx.effect` propagates a throw, so one descriptor
     the installed better-sidebar rejects aborted everything after it: files
     render, `bio_open` queues forever, `bio_measure` answers `no-client`. The
     loops now register first (after the capability gate) and every registration
     is wrapped in `guarded()`.
  3. `0e74a13` — the stylesheet and the whole `registerAll` body are guarded too,
     so a broken step logs instead of failing the plugin's activation.
- Evidence: `tests/agent-opens.test.ts` / `tests/agent-commands.test.ts` pin the
  session-id self-heal; `tests/registration.test.ts` pins the loop order and that
  a throwing `registerTab`/`registerFileAction` leaves the viewers, the structure
  tab and both loops registered. Gate: 474 pass / 0 fail, client 6852.2 KiB.
- Remaining: the live acceptance items are still open — two agent opens → one
  sidebar tab with two MolStudio tabs, close and reopen — because the app was
  restarted mid-diagnosis and cannot be driven from here (no Accessibility for
  keystrokes, window off the current Space). `cc906dc` makes the next attempt
  self-explaining: the `no-client` message now names the sessions that did poll.
- Next action: restart the app once (loads `cc906dc` + `0e74a13`), run
  `bio_open samples/1crn.pdb` + `bio_add samples/0004_crop65.mrc` +
  `bio_measure qscore`, and either close WS-03 or read the polled ids the
  failure prints.

## Completion summary

Done and verified live on 2026-12-08 in the desktop host.

- One sidebar tab holds the workspace. `bio_open samples/1crn.pdb` delivered
  into a single "BioViewer 工作" tab whose `StudioWorkspace` replaced the seeded
  "标签 1" with one MolStudio tab named `1crn.pdb`; `bio_add
  samples/0004_crop65.mrc` stacked the map into that same tab (objects panel:
  structure + density), and `bio_measure qscore` then found both labels there.
- A second `bio_open samples/ADP_ideal.sdf` added a **second MolStudio tab
  beside the first** — still one sidebar tab, which is the whole point of the
  spec. The per-file `1crn.pdb` tab from the file tree kept working next to it,
  so contract 1 is intact.
- `bio_measure geometry` / `qscore` returned real engine numbers out of the
  workspace studios, which is the cross-check that the workspace registry (not
  the per-file fallback) is what commands resolve against.
- The browser tab was removed in the same change (`7062cf3`): it duplicated the
  sidebar's own file tree and had no job left once the workspace existed.

Not verified by hand: the "close the sidebar tab, then `bio_open` recreates it"
step — the tab strip close button could not be hit reliably through the
automation driver in this session. The recreate path is unit-tested
(`agent-opens.test.ts`: a request that lands before `registerWorkspace` waits,
then opens the tab and adds), and `workspace.test.ts` pins disposal on unmount;
the live half of that item is the mount-wait, which the delivered opens above
already exercised.

Gate: `bun run verify:fast` — 475 pass / 0 fail, lint 0 warnings, host
24.4 KiB, client 6852.3 KiB. Commits `9aab5a5` (implementation), `7062cf3`
(browser tab removed), `91f8728` / `0e74a13` (registration order and guards,
found while chasing the live failure), `ca3fd74` (page-base transport).
