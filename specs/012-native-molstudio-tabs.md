---
id: "012"
title: "Native MolStudio tabs: one workspace surface in the sidebar"
status: Active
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

- [ ] One sidebar tab type, "BioViewer", whose body is a `StudioWorkspace`: the
      MolStudio tab bar is the multi-tab surface, not DSH's.
- [ ] `bio_open` adds a **workspace tab** (opening the BioViewer sidebar tab
      first when it is not mounted) and returns the workspace tab id; `bio_add`
      stacks into the **active** workspace tab.
- [ ] File-tree clicks keep their current per-file sidebar tabs, so
      better-sidebar's reload-after-write contract (AGENTS contract 1) survives;
      a file action "Open in BioViewer" pushes a file into the workspace instead.
- [ ] Closing the sidebar tab disposes the workspace and every studio in it; a
      `bio_*` request that lands while the workspace is unloaded creates it.
- [ ] `bun run verify:fast` passes and the live host shows two objects in two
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
| WS-01 | `BioWorkspace` + registry + sidebar tab registration | Unassigned | Pending | None | `bun test tests/workspace.test.ts` |
| WS-02 | `bio_open` / `bio_add` routing into workspace tabs | Unassigned | Pending | WS-01 | `bun test tests/agent-opens.test.ts tests/host-tool.test.ts` |
| WS-03 | File action + docs | Unassigned | Pending | WS-02 | `bun run verify:fast`, live host check |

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

## Completion summary

Filled when the workstreams close; this spec is Active.
