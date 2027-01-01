# AGENTS.md — dsh-bioviewer

Guidance for agents and humans working in this repository. Read this before
changing the client half: most of it records host behaviours that are not
discoverable from this repo's own code and that fail *silently* when broken.

## What this is

A **DeepSeek Harness plugin** that renders biomolecular files from the filesystem
in the DSH sidebar. It is a *consumer* of the third-party
[`dsh-better-sidebar`](https://github.com/omdsh-dev/DSH-better-sidebar) service:
it owns no sidebar, no file tree and no state store of its own — it registers
descriptors and renders components.

The viewer stack is Mol\* via `@molstudio/react`, the same stack as the
[BioViewer VS Code extension](https://github.com/shuuul/bioviewer), and
`@molstudio/core`'s controller API is the only surface this plugin uses to drive
Mol\*.

The project license is the **MIT + NO CLAUDE License (MITNC-1.0)**, not plain
MIT: see [LICENSE](LICENSE). `package.json` uses `SEE LICENSE IN LICENSE`; both
READMEs carry the MITNC section and badge. Keep those references in sync when
editing the license.

## Commands

| Command | What it does |
| --- | --- |
| `bun install` | Install dependencies |
| `bun run build` | Build `lib/index.js` (host half) and `lib/client.js` (client half) + `.d.ts` |
| `bun run typecheck` | `tsc -p tsconfig.json --noEmit` |
| `bun run lint` | `oxlint --deny-warnings` — a warning fails the gate, not just the log |
| `bun test` | `bun:test` suite |
| `bun run check:specs` | Validate tracked spec structure, lifecycle, IDs and index |
| `bun run verify:fast` | specs → lint → typecheck → build → test. **The gate**: `.husky/pre-push` and CI both run exactly this |
| `bun run screenshots` | Rebuild App Store-style product shots into `docs/screenshots/` (needs local Chrome + ffmpeg) |
| `bun run sync:molstudio-assets` | Regenerate `src/client/generated/molstudio-assets.ts` (seven embedded wasm modules + seven workers) from the installed `@molstudio/core` and `@molstudio/flashvesper`; the gate fails if it is stale |
| `bun run sync:mark` | Regenerate `src/client/generated/mark.ts` (the tab mark as a data URL) from `resources/img/icon-tab.svg`; `tests/mark.test.ts` fails if it is stale |
| `bun run build --no-minify` | Unminified bundle, for reading the emitted code |

Hooks: `pre-commit` runs `oxlint` on staged files (seconds, no tests);
`pre-push` runs `verify:fast`; `commit-msg` enforces Conventional Commits.
Do not add a second hook runner.

## Tracked specs

Use [specs/README.md](specs/README.md) for long-running, cross-repository or parallel
work that needs explicit acceptance and handoff. Reserve the next continuous ID
across `specs/` and `specs/archive/`, copy the template and index an Active spec
before implementation/parallel work. Never reuse, renumber or delete an ID.

The coordinator owns frontmatter, scope, shared decisions, index and closeout;
workers claim stable workstream rows before editing and append dated handoffs.
Only Draft/Active (in `specs/`) and Completed (in `specs/archive/`) are spec statuses;
blocked work is a workstream state with evidence, owner and next action.

Before closeout, satisfy or explicitly remove each acceptance criterion, sync
durable behavior into code/tests/docs and the nearest guidance, record exact
commands/results and any final experiment Git refs, and fill the completion summary.
Run `bun run check:specs` and `bun test tests/specs.test.ts` before and after moving
the same filename to `archive/` with Completed status and its index row in one change.
Keep frontmatter flat scalar and the two index tables numerically ascending.

`docs/VERIFICATION.md` points to historical evidence preserved byte-for-byte under
`specs/archive/evidence/`; it is not current acceptance. Do not rewrite it or claim
its unfinished browser/UI checks completed without fresh evidence in the active spec.
The dependency-free validator runs from cwd, and regression fixtures execute the real
script. CI must run the shared gate on Markdown/spec-only PRs too. Preserve Bun
1.5.0 in packageManager/CI (update both deliberately) and the existing manual-only
release policy; a spec-system change is not permission to add release automation.

## Architecture

```mermaid
flowchart TD
  user["User opens 1abc.pdb / map.mrc / 1abc.pdb.gz"]
  sidebar["dsh-better-sidebar editor tab"]
  matcher["matchFileViewer(path, head?)"]
  descriptor["our FileViewerDescriptor (fetchStrategy: custom)"]
  load["load(path, scope, signal)"]
  route["GET sidebar/file?sessionId&path"]
  gunzip["gunzip() via DecompressionStream"]
  payload["ViewerPayload (bytes | structure | markers | trajectory | sequence)"]
  viewer["BioViewer → &lt;Studio&gt;"]
  molstudio["MolStudio (loadStructure / loadVolume / loadPdb / loadAlphaFoldDb / loadEmdb / loadXrayDensity / loadMarkers)"]
  molstar["Mol*"]

  model["model calls bio_open / bio_add / bio_sequence"]
  tool["src/host/tool.ts"]
  registry["src/host/registry.ts (per-session queue)"]
  poll["src/client/agent-opens.ts long-polls GET bioviewer/open"]

  analysis["model calls bio_measure / ... / bio_crosslinks"]
  commands["src/host/commands.ts (per-session request + waiter)"]
  commandRoute["GET bioviewer/command · POST bioviewer/result"]
  executor["src/client/agent-commands.ts (resolve labels, call MolStudio)"]

  user --> sidebar --> matcher --> descriptor --> load --> route --> gunzip --> payload --> viewer --> molstudio --> molstar
  model --> tool --> registry --> poll --> viewer
  analysis --> commands --> commandRoute --> executor --> molstudio
  executor --> commandRoute
```

Note the two independent entry points into the same viewer: a user clicking a
file goes through better-sidebar's matcher and our `load()`, while an agent open
or add goes through the tool and the poll loop. `bio_open` always makes a new
**MolStudio tab inside the one workspace tab** (opening that sidebar tab first
when it is not mounted); `bio_add` stacks into the workspace's active MolStudio
tab, or into the newest per-file `BioViewer` studio when no workspace is
mounted. Both end at `MolStudio`.

| Path | Role |
| --- | --- |
| `src/index.ts` | **Host half.** Owns eleven model tools and six host routes (`open`, `command`, `result`, `ls`, `file`, `write`); also the loader row that makes the client half discoverable. |
| `src/host/tool.ts` | `bio_open` / `bio_add` / `bio_sequence` map targets and queue opens; `bio_measure` / `bio_align` / `bio_analyze` / `bio_interactions` / `bio_fit` / `bio_morph` / `bio_docking` / `bio_crosslinks` queue a command and await its bounded result. |
| `src/host/target.ts` | Pure target → `OpenRequest` mapping (no cordis, no DSH imports, so it tests alone). |
| `src/host/registry.ts` | Per-session open queue + parked long-poll waiters (consume-once, bounded). |
| `src/host/commands.ts` | Per-session analysis command queue + awaited results; mints ids, enforces the budget and the never-polled grace. |
| `src/host/route.ts` | The `GET /bioviewer/open`, `GET /bioviewer/command` polls and the `POST /bioviewer/result` answer. |
| `src/client/index.tsx` | **Client half entry.** Registers the viewers (trajectory coordinates included), the compressed-file sniffer, the structure/workspace tabs and the "open in workspace" file action. Owns stylesheet injection and the host-route resolver. |
| `src/client/agent-opens.ts` | The poll loop that receives agent opens/adds and dispatches them: workspace tab for `open`, active workspace studio for `add`, per-file fallback. |
| `src/client/agent-commands.ts` | The command poll loop: resolves labels against the live studio, calls MolStudio, reads ligand/restraint files when a command references a path, and posts bounded JSON back. |
| `src/client/studios.ts` | Live per-file `MolStudio` registry so `bio_add` can stack into the current file tab. |
| `src/client/workspace.tsx` | `BioWorkspace`: the body of the single sidebar tab, one `<StudioWorkspace>` per session with the engine/theme/locale wiring and the registry callbacks. |
| `src/client/workspaces.ts` | Per-session registry of the live workspace: add a MolStudio tab, follow the active studio, wait (bounded) for the tab to mount; `commandStudioFor` prefers it over the per-file registry. |
| `src/client/transport.ts` | Prefix-safe URL resolution for this plugin's own host routes. |
| `src/host/fs-route.ts` | The `GET bioviewer/ls` (one directory level), `GET bioviewer/file` (bounded bytes) and `POST bioviewer/write` (create-if-absent export) on `ctx.fs`. |
| `src/client/file-provider.ts` | `HostFileProvider` adapter over those two routes, handed to `<Studio fileProvider>` and `<StudioWorkspace fileProvider>`. |
| `src/client/save-file.ts` | `createDshSaveFile`: the `saveFile` prop passed to both MolStudio surfaces; posts export bytes to `bioviewer/write` and reports the host-chosen numbered name. |
| `src/client/trajectory.ts` | `pairTrajectoryPayload`: coordinate file + sibling topology, shared by the file viewer and an agent open. |
| `src/client/paths.ts` | `baseName` / `parentDirOf`, separator-agnostic (Windows drive paths arrive with backslashes). |
| `src/shared/formats.ts` | Pure format table + `detectBioFile` / `isBioFile`. Zero imports. Besides the original formats it claims `pqr`, `lammps_data` (`.data`/`.lammps`/`.lammpsdata`), DSN6 (`dsn6`/`brix`), `cube`/`cub`, `dx`/`dxbin`, `dscif` and MolViewSpec (`mvsj`/`mvsx`). `.lammpstrj` remains the paired coordinate trajectory; MolStudio 0.8's `lammps_traj_data` type is rejected by its public loaders at runtime and is not advertised. Volume formats include crystallography (`mtz`, `sfcif`/`sf`); structure-factor CIF named `*.sf.cif` is detected ahead of the generic `.cif` route. A topology (`.psf`/`.prmtop`/`.top`) is deliberately *not* a viewer format. |
| `src/shared/opens.ts` | The agent-open wire contract (`OpenRequest`, `parseOpenTarget`, …). Shared by both halves. Besides files and database structures it carries an ordered multi-path `sequence` request. Database sources are `pdb`, `alphafold`, `emdb` and `xray` (the last accepts `xray:` / `xray-density:` and loads `loadXrayDensity(id, { includeStructure: true })`), plus PubChem/CCD/SMILES/ESM Atlas. |
| `src/shared/commands.ts` | The analysis wire contract (command/result envelopes, metric requirements, parsers) for `measure`, `align`, `analyze`, `interactions`, `fit`, `morph`, `docking` and `crosslinks`. No DOM, no cordis. |
| `src/client/bytes.ts` | Fetches raw bytes from the host media route and gunzips them. |
| `src/client/load.ts` | `loadIntoStudio`: routes a payload to `loadStructure`/`loadVolume`/`loadPdb`/…/`loadXrayDensity`/`loadMarkers`/`loadTrajectory`/`loadStructureSequence`/`loadMolViewSpec`, and replaces a same-label object instead of stacking a duplicate. MTZ/SF-CIF files synthesize one volume per reflection channel under `<base> (2Fo-Fc)` / `(Fo-Fc)` / `(Anom)` / `(Map)` labels, and X-ray density produces `<ID>` plus `<ID> 2Fo-Fc` / `<ID> Fo-Fc`, so replacement matches those derived label+kind pairs rather than the file title. MolViewSpec imports track the returned `objectIds` per studio/path and remove only those before a reload. |
| `src/client/studio.tsx` | `BioViewer`: renderer of an already-fetched payload; registers its studio so `bio_add` can stack further objects. |
| `src/client/cmm.ts` | Pure, DOM-free `.cmm` parser producing `@molstudio/core`'s `MarkerSet[]`. |
| `src/client/file-view.tsx` | The viewer's leaf components (`BioFileView`, `StructureTabView`, `BioNotice`). Every payload carries a `kind`, so there is one render path. |
| `src/client/theme.ts` | DSH colour-scheme detection (mirrors the host's own logic). |
| `src/client/engines.ts` | The wasm-engine wiring: `<Studio studioOptions>` gets embedded data-URL wasm for scene (0.8's main-thread kernel behind the whole viewer, `wasm`), surface, metrics, trajectory, crystallography, DAQ (`daqEngine`), and FlashVESPER (`computeBackend` via `@molstudio/flashvesper`), plus blob-URL workers for every worker-backed engine, with the packaged defaults left dead. |
| `src/client/generated/molstudio-assets.ts` | Generated wasm bytes, worker sources and their digests (10.2 MB). Regenerate with `bun run sync:molstudio-assets`; never edit by hand. |
| `scripts/build.ts` | The build. Produces both halves, the `__ModuleLoader__` wrapper, and defines an inert `import.meta.url` so no builder path lands in the bundle. |
| `scripts/sync-molstudio-assets.ts` | Regenerates the embedded MolStudio engine assets from `node_modules` (7 wasm modules, 7 workers); `tests/wasm-asset.test.ts` enforces the copies. |

## Host contracts you must not break

These were read out of the installed `dsh-better-sidebar` and
`@molstudio/core`, not assumed. Each one fails quietly if you get it wrong.

1. **`fetchStrategy: 'custom'` means *we* fetch.** The host calls
   `load(path, scope, signal)` and renders the component with the resolved value
   as `customData`; it never calls `fs.read` for us. That single fetch point is
   what gives us the host's `AbortSignal` and its automatic reload after a
   successful model `write`/`edit`. Fetching inside the component would
   double-fetch and lose both.

2. **Viewer `exts` are matched against the LAST dot segment.** `extOf()` in
   `dsh-better-sidebar/src/client/paths.ts:105` returns
   `path.slice(lastIndexOf('.') + 1).toLowerCase()`, and 0.33 added (0.34 keeps)
   a guard that returns `''` when the slice still contains a separator: a dot in a directory
   name is not an extension, so `/data/dir.name/file` yields `''`. `1abc.pdb.gz`
   therefore has extension **`gz`**, not `pdb.gz`. Consequences:
   - never put a compound `"pdb.gz"` in a descriptor's `exts` — it can never match;
   - never put `"gz"` in a per-format `exts` — pass one would claim *every* `.gz`
     file in the workspace;
   - compressed files are routed by the **sniff-only catch-all** in
     `src/client/index.tsx` (`exts: []` + `detect`). The host yields on it while
     no head bytes exist, then consults it on the binary re-match, where `detect`
     sees the gzip magic.

3. **The client bundle is a classic script, not a module.** It must register a
   factory via `window.__ModuleLoader__.load({ id, factory })`, where `id` equals
   the package name. The factory receives a synchronous `require` that resolves
   only shell-owned specifiers; anything else throws loudly at materialization.
   Keep the external list exactly `react`, `react-dom`, `react-dom/client`,
   `react/jsx-runtime` — everything else (Mol\*, MolStudio) is bundled.

4. **The host's client runs React 19.3.1.** The shell's
   `@deepseek-ai/dsh-client-ui-react` provides `react`, `react/jsx-runtime`,
   `react-dom`, `react-dom/client` and `@tanstack/react-virtual` from the shared
   module table, and DSH 0.3.0 no longer supports React 18. The components here
   use APIs that exist in both (`useId`, `useSyncExternalStore`, `useRef`
   with an argument), so nothing had to move; a React 19 removal
   (`ReactDOM.render`, `findDOMNode`, `defaultProps`, string refs) would break
   them, and the MV3-era `JSX` global is gone from the type surface.

5. **A native tab body is a fixed-height block scroller, not a flex container.**
   Every component root needs `height: 100%; min-height: 0`.

6. **`hostRouteUrl()` resolves host routes — never write a leading slash, and
   never resolve against `__DSH_TRANSPORT__.streamBaseUrl`.**
   `fetch('/sidebar/api/…')` pins the request to the origin root and breaks
   reverse proxies that mount the GUI under a sub-path. The base is the **page's**
   own (`document.baseURI`), not the injected stream origin: inside the desktop
   shell the page is `dsh-app://app/` while `streamBaseUrl` is the Host's
   `http://127.0.0.1:<port>`, and the shell forwards every non-static
   `dsh-app://app` path to the Host same-origin — while the Host answers plugin
   routes with **no** `Access-Control-Allow-*` headers, so a route resolved
   against the stream origin is blocked by CORS. That failure is silent: the
   loop throws into `console.warn`, the host reports "no client has ever
   polled", and the file viewers keep working because they go through
   better-sidebar's own resolver (`hostHttpBase()`, read out of 0.34 — see
   `src/client/transport.ts`).

7. **Better-sidebar is an optional peer.** It must never appear in a static
   `inject` list, or the plugin would sit pending forever on a host without it.
   Registration goes through `ctx.inject(['betterSidebar'], …)`.

8. **One style element id per owner.** `index.tsx` and the notices module each
   inject a stylesheet with the "create it if it is not already there" pattern; a
   shared id makes whichever runs second inject nothing, silently.
   `tests/style-ids.test.ts` pins uniqueness.

9. **Reload replaces, it does not append — keyed on label AND kind.**
   `MolStudio.loadStructure` has no dedupe, so a naive reload stacks a second
   object with the same label. `loadIntoStudio` removes matching objects first
   via the public `getSnapshot()` / `remove(id)`, and the key is a pair:
   - **label**: for database entries the payload title alone is not enough,
     because the loaders name the object themselves (`loadPdb` uppercases the id,
     `loadEmdb` normalises to `EMD-1234`, `loadAlphaFoldDb` uses the API's
     `entryId`), so `structureLabels()` matches against every label MolStudio can
     actually produce. AlphaFold matches existing labels in the exact
     `AF-<accession>-` namespace as well as its fallback, never a guessed `F1`
     suffix or an accession prefix without its separator.
   - **kind**: `StudioObject` is a discriminated union, and matching on the label
     alone would let a marker set called `markers` delete a structure that merely
     shares the name. The kind is per source, not per route — **`loadEmdb`
     produces a `volume`, not a structure** (it applies `DownloadDensity` and
     reads the result out of `plugin.managers.volume.hierarchy`), so keying EMDB
     as `"structure"` matches nothing on reload and silently restores the
     duplicate-stacking bug. When a studio cannot report a kind the match falls
     back to label-only, so it replaces rather than silently removing nothing.
   - **derived labels**: `loadVolume({ format: "mtz" | "sfcif" })` is
     intercepted by MolStudio 0.4 and synthesizes maps named
     `<base> (2Fo-Fc)` / `(Fo-Fc)` / `(Anom)` / `(Map)` (stripping `.mtz` or
     `.(sf.?cif|sfcif|cif|ent)` from the label exactly as
     `volume/crystallography.js` does; a bare `.sf` is not stripped); X-ray
     density (`loadXrayDensity(..., { includeStructure: true })`) creates the
     structure `<ID>` plus volumes `<ID> 2Fo-Fc` and `<ID> Fo-Fc`. `load.ts`
     mirrors those derivations and removes the full label+kind set before
     loading, so a reload replaces all generated objects instead of stacking a
     second set of channels.
   The workspace keeps the same rule: every MolStudio tab is its own studio and
   every plugin-driven payload goes through `loadIntoStudio`, so an in-place
   reload (or a second `bio_add` of the same label) replaces within that tab.
   The agent never reuses a workspace tab for a different object — `bio_open`
   adds one — and a DSH file-tree click still reloads its own per-file tab, not
   a workspace tab, because that descriptor is where the host's post-write
   `load()` call lands.
   **MolStudio's own Add object file picker needs an explicit guard.**
   `@molstudio/react` 0.7.0's `loadPickedFiles` (Open file… / Open folder)
   calls `studio.loadStructure` / `studio.loadVolume` directly and never
   reaches `loadIntoStudio`; a second picker load therefore stacked a duplicate
   `1crn`. `BioViewer` (`onReady`) and `BioWorkspace` (`onTabReady`) call
   `installStudioLoadGuard(studio)`. It wraps those two public methods so they
   queue on the same per-studio chain and remove the same label+kind first
   (including MTZ / SF-CIF derived channel labels); `loadIntoStudio` calls the
   captured original loaders, not the wrappers, so it cannot deadlock behind
   its own queue. `tests/load.test.ts` pins direct structure/volume reloads,
   concurrent direct calls and the guard without a `loadIntoStudio` round-trip;
   `tests/fixtures/viewer-lifecycle.tsx` pins the mounted-viewer wiring.
   Removal and load are serialized together per studio. Queued work uses its
   effect's AbortSignal so superseded requests never start. Core **0.1.5** makes
   `getSnapshot()` flush a scheduled rebuild, so a read right after an awaited
   load sees the committed objects; the queue still yields before reading —
   harmless on 0.1.5 and required on the 0.1.4 build, where snapshots were batched
   on a timer and a resolved loader alone did not guarantee its objects were in
   the snapshot. **0.3.5** keeps that shape while adding disposal semantics: a
   volume or marker set whose cell is still pending is still omitted until it
   resolves (0.3 implements it as a `null` return from `describeVolume` /
   `describeMarkers` that `buildObjects` filters out), a failed
   `loadStructure`/`loadVolume` still discards its partial node and rejects, and
   `dispose()` now aborts every in-flight network fetch and rejects later or
   mid-flight loads with `"MolStudio has been disposed."` That last one is why
   `bio_add` into a tab that is closing reports an error instead of silently
   succeeding; the existing `reportError` path is the right surface for it.
   All of these lean the same way for the queue: removal only ever reads
   committed objects.
   Database-tab payload identities must stay stable across theme/parent renders:
   `BioViewer` intentionally uses a new payload identity as the file-reload signal.
   **MolViewSpec cannot be replaced by label+kind.** One `.mvsj`/`.mvsx` import
   can create several structures, volumes and labels whose labels come from the
   spec, and `loadMolViewSpec` defaults to `clear: true`, which would erase the
   user's other objects. `load.ts` therefore passes `clear: false` and records
   the returned `objectIds` per studio + payload path; a reload removes those
   exact ids (when still present) and imports again. `bio_add` and `bio_open`
   both use this path. Tests with a real headless scene show the first import
   can be followed by a structure sequence and that the tracking, not a title
   guess, is what prevents duplicate objects. **Structure sequences** use
   `kind: "sequence"` and remove only a same-title structure before
   `loadStructureSequence`. Their frames are structure/molecule files only;
   volumes and trajectories are rejected at queue time and again in the payload
   builder.

10. **`ctx.sidebarRight` is client-only, so an agent open needs a host route.**
    `@deepseek-ai/dsh-client-ui-sidebar-right`'s host half is literally
    `export declare function apply(): void` — "the Sidebar contributes nothing to
    the host tree". There is therefore **no host-side API** that pushes an open
    into the browser, which is why `bio_open` / `bio_add` exist: the tool queues
    a request (`src/host/registry.ts`), the client long-polls it back
    (`GET /bioviewer/open`), and the client calls `ctx.betterSidebar.openTab` to
    mount/point at the workspace (or, with no workspace, `openFile` / the hidden
    structure tab) and then `loadIntoStudio` on the resolved studio. Do not
    "simplify" this into a host-side sidebar call; there isn't one. Two consequences worth remembering: the poll is **consume-once**, so a
    request reaches exactly one client (same guarantee better-sidebar's
    agent-open socket gives), and `apply()` must never throw on a partial service
    — `registerAll` capability-checks `getSnapshot`/`subscribeState` and degrades
    to "agent opens disabled" rather than taking the viewers down with it.

11. **Never read a host service with `ctx.get` at `apply()` time.** This plugin's
    activation is **not** ordered after the services it uses, and the race is
    silent: `apply()` ran before the webserver was provided, `ctx.get("webServer")`
    returned `undefined`, both host registrations took their documented
    "degrade to a no-op + log" path, and the plugin *looked* mounted while
    `/bioviewer/open` answered the server's generic 404 with no `content-type`.
    Nothing threw and no test failed — a fake ctx whose `get` always answers
    cannot see this. Use `ctx.inject([...], (scoped) => scoped.effect(...))`
    instead: registration happens the moment the services exist, the UI half is
    still not gated (a static `inject` would block the whole plugin), and a host
    that never provides them never registers. `tests/host-tool.test.ts` models the
    real ordering (`inject: "now" | "manual" | "never"`) and pins the dep list.
    Only a live `dsh --profile web` run caught this, so re-run the host check in
    "Verifying on a real host" below after touching `src/index.ts`.
    `ctx.fs` follows the opposite rule on purpose: `registerFsRoutes` sits in the
    same effect as the other routes but reads the service **per request**, so a
    composition that mounts no filesystem backend still boots the plugin and only
    the filesystem routes answer an error. Do not add `"fs"` to the `inject` list —
    that would gate the whole host half (tools and open route included) on a
    backend the viewer does not need.
    The **write** route must also pass the per-session sandbox policy as the
    fifth `writeBytes` argument: `ctx.get("sandboxPolicy").resolve({ session })`
    when `fs.sandboxMode` is defined (the same resolution the host's own fs tools
    use). Omitting it makes the sandbox fall back to `resolve()` with no session,
    i.e. the deployment/process cwd, so a session rooted in another workspace
    gets `FS_SANDBOX_DENIED` even though the file is inside its own cwd. If a
    confining fs is mounted without the policy service, answer `503` rather
    than write under the wrong root. `FS_SANDBOX_DENIED` / `FS_PERMISSION_DENIED`
    map to `403`; a missing session id still gets `400`.

12. **Marker models are drawn by `@molstudio/core`, not by us — and that needs
    0.1.4.** Mol\* 5.13 genuinely has no public shape builder (`plugin.builders`
    is only `data`, `structure`, `preset`), so this plugin cannot build the shape
    node itself. MolStudio can: `MolStudio.loadMarkers(set)` adds a set as one
    object, and `setMarkerColor` / `setMarkerSize` drive its display. **This API
    does not exist in 0.1.3** — markers need ≥ 0.1.4 and the repo pins `^0.4.0` (the wasm
    wiring below needs 0.1.6+); lowering the pin silently turns every marker model
    back into an error and disables the wasm engines. `src/client/cmm.ts` therefore
    only has to produce `MarkerSet[]`; `loadIntoStudio` hands each set to
    `loadMarkers`, and markers render *beside* other objects, which is the point
    (prompt points over a density map). 0.3.5 `structuredClone`s the set, so a
    caller that mutates a set after loading cannot corrupt state, though it
    **validates before cloning** (`validateMarkerSet`): a blank label, an empty
    marker list, a non-finite position, a non-positive radius or a colour that is
    not `#rrggbb` now rejects instead of drawing. `cmm.ts` already guarantees all
    of those (it rejects an empty `marker_set` itself, defaults link radius 0.2,
    clamps colours to `#rrggbb`), so the parser stays the only place that needs
    to know the rule.

13. **Every wasm kernel is embedded, never routed.** `@molstudio/core` 0.8.0
    ships six kernels (plus FlashVESPER in `@molstudio/flashvesper`), and each
    resolves its wasm module — and, except for scene, its worker — from
    `import.meta.url`:
    - **scene** — `molstudio-scene.wasm` (4,465,451 B): 0.8's main-thread kernel
      behind the entire viewer (scene graph, snapshots, structure/volume/marker
      loading, analysis input). It has **no worker**. Its option is the top-level
      `wasm` (`STUDIO_OPTIONS.wasm`), not an `*Engine` sub-object, and the
      packaged default is `new URL("../assets/molstudio-scene.wasm",
      import.meta.url)` — missing this wiring breaks every viewer, not one
      feature.
    - **surface** — `molstudio-wasm-engine.wasm` (875,387 B): marching-cubes
      isosurfaces for volumes, plus the US-align kernels structure superposition
      uses (including `mc_mesh_region` / `mc_lines_region`). Sources:
      `dist/compute/worker.js`, `dist/compute/wasm-core.js`.
    - **metrics** — `molstudio-metrics.wasm` (981,101 B): Q-score, map-model CC,
      DockQ, half-map FSC, prediction metrics (`metrics-worker.js`,
      `metrics-wasm.js`).
    - **trajectory** — `molstudio-trajectory.wasm` (235,604 B): MD coordinate
      decoding, including `tj_analyze_cpu` RMSD/Rg/RMSF
      (`trajectory-worker.js`, `trajectory-wasm.js`).
    - **flashvesper** — `molstudio-flashvesper.wasm` (643,773 B): FlashVESPER
      fitting with WebGPU and CPU paths, plus a *second* worker for its CPU pool
      (`flashvesper-cpu-worker.js`). Wired through `computeBackend` with
      `@molstudio/flashvesper`'s `createFlashVesperBackend`.
    - **crystallography** — `molstudio-crystallography.wasm` (148,065 B):
      MTZ / structure-factor CIF reflection parsing and 2Fo-Fc / Fo-Fc map
      synthesis (`crystallography-worker.js`, `crystallography-wasm.js`); the
      option key is `crystallographyEngine`.
    - **daq** — `molstudio-daq.wasm` (199,553 B): cryo-EM local validation with
      WebGPU or a CPU worker (`daq-cpu-worker.js`, `daq-wasm.js`); option key
      `daqEngine`.

    MolStudio 0.8 keeps the public controller surface as aliases: `MolStudio` /
    `MolStudioOptions` now re-export the new `SceneStudio` /
    `SceneStudioOptions` from the root entry, and `@molstudio/react` still
    exports `Studio`, `StudioWorkspace`, `StructureGrid`, `SettingsDialog`,
    `loadPickedFiles` and `CATALOGS` (its types now come from
    `@molstudio/core/scene`, which the root re-exports). The breaking part is
    the wasm default described above.

    Our client half is one classic script (`import.meta` is not a module) and the
    shell serves no sibling asset, while Bun *rewrites* `import.meta.url` to the
    build machine's absolute `file://` path — so every packaged default points at
    nothing and the feature that needed the engine fails with no visible error
    (the surface engine silently falls back to Mol*'s parsed isosurface).
    `scripts/sync-molstudio-assets.ts` therefore generates
    `src/client/generated/molstudio-assets.ts` (wasm base64, worker IIFEs,
    digests), `src/client/engines.ts` turns them into data URLs plus blob-URL
    `makeWorker`/`makeCpuWorker` callbacks, and `src/client/studio.tsx` passes
    `studioOptions={STUDIO_OPTIONS}` (which includes `wasm`).

    **All seven are wired, not just the surface one.** `<Studio>` exposes the
    analysis engines from its toolbar and enables the controls from the scene
    alone — one structure enables Metrics, one structure *plus one volume*
    enables Fit map, crystallography loaders call the crystallography engine,
    and trajectory analysis calls the trajectory engine — so an unwired engine
    is an enabled button that always fails. Contract 12's marker argument
    applies verbatim. The scene kernel is a different failure mode: everything
    is broken without it.

    `tests/wasm-asset.test.ts` fails when the installed package moves without a
    re-sync (version, wasm bytes, wasm sha256, upstream worker and module
    digests), instantiates all seven modules and asserts a few ABI exports each,
    and compiles every worker as a classic script. `tests/build.test.ts`'s C4
    block then proves the built bundle carries each base64 exactly once and no
    `file:///` or builder path. A MolStudio bump is `bun install` +
    `bun run sync:molstudio-assets`.

    The sync script's `EngineSpec.worker`/`module` are optional precisely for the
    scene kernel: it has a wasm module and no worker/module digests, and emits no
    `workerSource`. Do not give it a fake worker just to keep the spec uniform.

    Two things to keep when touching the sync script:
    - **Rewrite `import.meta.url` inside every bundled worker.** Bun folds it
      away for surface/metrics/trajectory but not for FlashVESPER, and a classic
      worker that still contains `import.meta` fails to parse, so the script
      replaces it with the same inert URL `scripts/build.ts` defines and then
      compiles the result with `new Function`.
    - **Keep `MOLSTUDIO_ENGINES` explicitly typed.** It holds ~7.5 MB of wasm
      (10.2 MB generated TS with workers); an inferred literal makes `tsc` refuse
      to emit the declarations (TS7056).

    `preferMainThread` stays unset so the worker tier is tried first: mesh
    building then does not block the shell's UI thread, and every factory throws
    when the platform has no `Worker`/`Blob` so the engines fall back to
    wasm-in-page instead. Periodic solids match Mol* `useGpu` and stay lazy (no
    worker on open). Oversized grids downsample in-process (`ds_from_staging`);
    the worker still speaks `downsample`/`downsampled` so a stale embedded worker
    is caught.

14. **An analysis tool is a *round trip*, not a push.** `bio_measure`,
    `bio_align`, `bio_analyze`, `bio_interactions`, `bio_fit`, `bio_morph`,
    `bio_docking` and `bio_crosslinks` return results, and the results do not
    exist on the host: the live `MolStudio` (with its wasm engines) is
    browser state. The shape is therefore: the tool calls
    `CommandRegistry.request()`, which mints an id, queues `{ kind, id, … }` and
    awaits a per-request promise; the client loop long-polls
    `GET /bioviewer/command`, resolves labels against `getSnapshot()`, calls the
    MolStudio method, and POSTs `{ sessionId, result }` to
    `/bioviewer/result`; the route hands that to `registry.submit()`. `submit()`
    requires the same session and a still-live id. A duplicate or late POST
    returns `accepted: false` — a race, not an error — and is logged, never
    re-delivered. Commands address objects by **label**, never by snapshot
    index: indices shift as the user loads and removes objects, while the label
    is what the model already saw in `bio_open`'s result.

    Budgets are layered on purpose: the tool waits at most `COMMAND_WAIT_MS`
    (60 s), the poll holds at most `COMMAND_HOLD_MS` (25 s) and re-polls, and a
    session that has never polled fails with `no-client` after
    `min(3 s, timeout/4)` instead of burning the full minute. Every failure is a
    `CommandFailure` whose `code` is one of the shared `COMMAND_ERROR_CODES`
    (`no-client`, `timeout`, `unknown-label`, `wrong-kind`, `ambiguous-label`,
    `engine-error`, …); the tool renders it as one line containing the code and
    the message. Do not turn this into a websocket or a host-side engine call:
    only the client half has a studio, and unloading must settle every parked
    poll (with `null`) and every pending request (with `aborted`) so a closing
    tab cannot leave a tool waiting. A result POST that arrives after that is
    refused.

    The extended commands keep the same 60 s budget and label addressing:
    `analyze` resolves the metric's fixed role list (`sasa`/`pockets`/
    `water-check` one structure, `volume` one volume, `waters`/`daq` structure +
    volume); `interactions` resolves one structure, or receptor + ligand when a
    ligand is supplied; `fit` resolves a volume and a structure-or-volume;
    `morph` resolves two distinct structures. `docking` and `crosslinks` resolve
    an existing structure and read a file by path **through the same host byte
    route as the client's `readFile`** injected into the command loop — the host
    never hands raw ligand/restraint bytes through a tool argument. Returned
    arrays are deliberately bounded: 200 contacts, 20 pockets/peaks, 50 water
    issues/crosslinks, 10 fit poses, 64 morph RMSDs, 32 docking poses, 24 SASA
    groups/interfaces; truncation is reported with `*Truncated` fields. DAQ's
    `perResidue*` typed arrays are omitted, not JSON-stringified. `bio_docking`
    removes a previous ligand object with the same label+kind before loading,
    except that it never removes the receptor itself. Tests in
    `tests/agent-commands.test.ts` drive every analysis dispatch and the
    docking/crosslinks file readers, and assert contact positions are stripped.

    The 0.4 `trajectory` metric runs `MolStudio.analyzeTrajectory(id, { refFrame: 0,
    maxFrames: 200, pairwise: false })` and projects the result into plain
    numbers: at most 200 RMSD/Rg/times points, plus a per-residue RMSF profile
    sampled to at most 512 points (`TRAJECTORY_ANALYSIS_MAX_FRAMES` /
    `TRAJECTORY_ANALYSIS_MAX_PROFILE_POINTS` in `src/shared/commands.ts`). It
    deliberately omits `pairwiseRmsd`, whose frame² matrix would blow the
    command-result node budget; never widen these caps without rechecking
    `parseCommandResult`'s budget.

15. **One sidebar tab, N MolStudio tabs — and no `selectTab`.**
    `<StudioWorkspace>` (spec 012) owns the tab bar: `addTab(spec?)` returns
    `{ tab, ready }`, where `ready` is the tab's `MolStudio` and rejects if the
    tab is closed before its viewer exists; `closeTab(id)` refuses the last tab
    unless the workspace also has a grid. The handle exposes **no**
    `selectTab`/`setActiveTab`, so the user's active tab — reported by
    `onActiveStudioChange(studio, tab)` — is the only reliable `bio_add` target.
    Two consequences that fail silently:
    - `StudioWorkspace` always seeds one default tab when `initialTabs` is empty
      (it also refuses to close the last tab), so a naive `bio_open` leaves a
      blank "Tab 1" beside its object. The registry (`src/client/workspaces.ts`)
      passes a known seeded id and closes it on the first `addTab`; do not remove
      that, and do not expect the first add to be "tab 1".
    - `openTab()` only *queues* the sidebar tab; the component mounts on a later
      paint. `bio_open` therefore opens the tab, waits (bounded by
      `WORKSPACE_OPEN_TIMEOUT_MS`, 10 s) for `registerWorkspace`, and only then
      adds — a synchronous `addTab` right after `openTab` has no handle and must
      not be invented.
    The workspace root is a native tab body, so contract 5 applies to it too:
    `height: 100%; min-height: 0`, and `StudioWorkspace` fills the box. Every
    tab's `<Studio>` gets `studioOptions={STUDIO_OPTIONS}` (contract 13), so an
    agent-opened tab has the same embedded wasm as a per-file viewer.

16. **A trajectory is a pair, and both entry points must pair it.**
    `MolStudio.loadTrajectory({ model, coordinates })` needs a topology
    (`.psf` / `.prmtop` / `.top`) or any structure format, *plus* the coordinate
    stream (`xtc`, `trr`, `dcd`, `nctraj`, `lammpstrj`). No surface in DSH ever
    hands a viewer two files, and a directory is not a file at all, so
    `src/client/trajectory.ts` lists the clicked file's own directory through the
    file provider and lets `@molstudio/core`'s `pairTrajectoryFiles` decide:
    **exact stem match first** (then `formatPriority`: topology > `gro` /
    `lammps_data` > the rest), then the longest common prefix ≥ 2 characters,
    then the single leftover model/coordinate pair. Three things must stay true:
    - **Both callers use it.** The file-tree viewer and `bio_open` reach the pair
      through the same `pairTrajectoryPayload`; wiring only the descriptor path
      leaves the model with a "pair it with a topology" error for a file the
      toolbar can open, which is exactly the bug that shipped once.
    - **Nothing pairs = a named error.** The message has to list `.psf`,
      `.prmtop`, `.top`, `.gro`, `.pdb`, because "no object appeared" is
      indistinguishable from a broken viewer. Do not fall back to loading the
      coordinate file alone.
    - **Binary stays bytes.** Text coordinates/formats are decoded; `xtc`/`trr`/
      `dcd`/`nctraj` are passed as `Uint8Array`. Decoding an XTC corrupts it.
    The pair needs two host capabilities, so they are injected rather than
    imported: `GET bioviewer/ls` (one directory level) and the byte route. Both
    live in `src/host/fs-route.ts` on **DSH's own `ctx.fs`** — not `node:fs` —
    so the same code works on a sandboxed or remote backend, and
    `src/client/file-provider.ts` adapts them to MolStudio's `HostFileProvider`,
    which is what makes the workspace `+` menu's file browser and "Load
    trajectory" dialog work at all (`<Studio>` passes
    `fileProvider ? openFileBrowser : undefined` into its add menu). A host
    without `ctx.fs` answers those two routes with an error; the viewers keep
    working because they read through better-sidebar's route.

## DSH version coupling

The repo is built and tested against **DSH 0.4.0-rc.2**, the runtime inside the
desktop app: `@deepseek-ai/*` devDependencies are `^0.4.0-rc.2`. The declared
floor still admits **0.3.0-rc.1** on purpose: `engines.dsh` is
`^0.3.0-rc.1 || ^0.4.0-rc.1` (when it is present it decides **alone** — DSH then
ignores every `@deepseek-ai/*` peer range), and the `@deepseek-ai/dsh-tools`
peer uses the same disjunction. The 0.3.0-rc.4 → 0.4.0-rc.1 upgrade guides
(`v0.3.0-rc.4/`, `v0.4.0-alpha.1/`, `v0.4.0-alpha.2/`, `v0.4.0-alpha.3/`) list
no break reaching a surface this plugin uses: the Cordis `EventOptions` object
replaces only a boolean `prepend` shorthand (this plugin registers no
listeners), the associated-service-key colon change touches no key here
(`webServer`, `tools`, `fs`, `workingDirectory`, `sessions` are plain keys),
the LLM map declarations move only `declare module` targets (we only import
`ContentBlock`), and the Session directory readers affect a client entry point
we never imported. The 0.4.0-rc.1 → 0.4.0-rc.2 guide (`v0.4.0-rc.1/` has no
items; `v0.4.0-rc.2/` only changes POSIX mode to `0644` for new text files
written through `write`, `apply_patch` and `ctx.fs.writeText`; this plugin now
writes binary exports through `ctx.fs.writeBytes`, where that text-mode note
does not apply) reaches no surface here. The explicit second comparator is
required because a pre-release satisfies only a comparator set that names a
pre-release of its own
`[major,minor,patch]` tuple: `^0.3.0-rc.1` alone refuses `0.4.0-rc.1`, and a
plain `>=0.3.0-rc.1 <0.5.0` refuses it too under standard semver. The other
declared requirements are `@deepseek-ai/cordis` `^4.2.0` (devDependency
`^4.3.0`, the version in the 0.4.0-rc.2 runtime; `^4.2.0` admits both the old
4.2.x and 4.3.0) and `engines.node` `>=24.22.3` (the host's own floor:
`^24.22.3 || >=26.13.1`). The repo also declares
`packageManager: "bun@1.5.0"`, matching `@types/bun` and both GitHub workflows.
The 0.4.0-rc.2 shell still provides React 19.3.1 through
`@deepseek-ai/dsh-client-ui-react`, so the client externals are unchanged.

The optional `dsh-better-sidebar` peer spans `>=0.34.0 <0.38.0`, tested against
**0.37.0**. 0.36.0 rewrote `client/service.d.ts` from method syntax to property
arrows (`registerTab: (descriptor: TabDescriptor) => () => void`), so
`tests/contract.test.ts` pins the parameter and return types across either
emitted form; 0.37.0 keeps that `client/service.d.ts` byte-for-byte identical.
0.36.0 also registers a sixth built-in viewer, `image`, and removes the image
extensions from its host-owned hand-over set (`HOST_OWNED_EXTS` is `xlsx`,
`xls`, `csv`, `tsv`, `fods`, `pdf`, `svg`, `doc`, `docx`, `ppt`, `pptx`); both
registration tests pin that same set against 0.37.0. 0.37.0 changes background
`reveal: false` handling in the native surface and image-viewer internals; no
method this plugin calls changed. Its `engines.dsh` is
`>=0.4.0-rc.1 <0.5.0`, while 0.36.0 and earlier in this range still admit DSH
0.3.x — the plugin's wider peer range spans both host generations, and a 0.3
host must pin `dsh-better-sidebar@0.36.0` (the resolver then cannot pick 0.37.0
because its own DSH peers require 0.4). The range was widened only after the
whole suite ran against the installed 0.37.0 **and** a throwaway 0.4.0-rc.2
host showed the client half applying under it — see "Verifying on a real host".
A future major/minor that changes the service surface still needs its own diff
plus test run before the upper bound moves; do not widen on "it probably
works". **0.33.0 is refused on 0.3.0**: its row never reaches `active`,
`ctx.betterSidebar` never exists, and the plugin silently degrades to
"viewers not registered" even when its own version check passes.

The 0.2.2 → 0.3.0 hop and the 0.30.1 → 0.34.0 sidebar hops surfaced two
resolution traps, one stricter host registration, one **deleted host API**, one
React runtime swap and two registry facts worth pinning:

- **Admission is the host's, and 0.3.0 moved it.** `ctx.connection` no longer has
  `requestRejection()`; it exposes `admit(request): PeerAdmission` (`{ peer }` or
  `{ rejection: 401 | 403 | 503 }`). More importantly the webserver authorizes
  every route **before** its handler runs (`auth` defaults to `'required'`,
  `@deepseek-ai/dsh-host-webserver/src/index.ts:635-646`) and answers `401
  unauthorized` itself. The six routes here therefore carry **no fence**: a
  handler that runs was already admitted, and the old in-handler fence did not
  merely become redundant — it threw `TypeError` on **every** request, because
  the method it called was gone. `tests/host-tool.test.ts` and
  `tests/fs-route.test.ts` pin the new rule by asserting the plugin never reads
  `connection`. Consequence for verification below: a request without a cookie
  is now refused by the shell before our code, so it no longer proves that a
  route registered.

- **A pre-release does not satisfy a plain caret range of an older series.**
  `^0.2.1-rc.1` does *not* admit `0.2.2-rc.1`: npm only lets a pre-release match a
  comparator set that names a pre-release of its own `[major,minor,patch]` tuple.
  The peer floor therefore has to move with the host even when the code is
  source-compatible — otherwise a package manager that enforces peers rejects the
  plugin on the very host the repo tests against. `tests/contract.test.ts` pins
  this: every declared peer range must admit the version CI actually installs.
  Within one series the rule is friendlier: `^0.3.0-rc.1` admits `0.3.0` when it
  ships, but it does **not** admit `0.2.2` or `0.4.0` — which is exactly the
  refusal this repo hit after the desktop app moved from 0.2.2-rc.5 to
  0.3.0-rc.1 with `@deepseek-ai/dsh-tools: ^0.2.2-rc.5` still in the manifest.
- **One `cordis` copy is what the typecheck needs.** `dsh-better-sidebar` 0.28.2
  declared its DSH peers as `^0.2.1-rc.1`, which excludes the 0.2.2 pre-releases,
  so bun nested a full 0.2.1 closure — its own `@deepseek-ai/cordis` included —
  under `node_modules/dsh-better-sidebar/`. The package's
  `declare module '@deepseek-ai/cordis'` augmentation for `ctx.betterSidebar`
  merged into that nested copy while `src/client/index.tsx` imported the hoisted
  one, so the augmentation silently disappeared and `tsc` reported `Property
  'betterSidebar' does not exist on type 'Context'` (a temporary `tsconfig.json`
  `paths` remap papered over it). 0.30.1 fixed that, and **0.34.0 keeps it fixed**
  (peers `^0.3.0-rc.1` plus `cordis ^4.2.0`, which admit the host; the remap is
  gone, and `node_modules/dsh-better-sidebar/node_modules/@deepseek-ai/` no
  longer exists). If a future pin
  reintroduces a closure that excludes the host's version, check
  `node_modules/dsh-better-sidebar/node_modules/@deepseek-ai/` before reaching for
  `paths`; the honest fix is a sidebar release whose ranges admit the host.
- **`ToolsService.register` is strict.** 0.2.2 made it throw unless the tool declares
  `output { schema, render }` and the compiled schema stays inside the enforced
  JSON-Schema subset (object nodes need explicit `additionalProperties`; in the
  author DSL every output property carries `required: true`, which `defineTool`
  compiles to a root `required` array). The plugin already complies, but a fake
  ctx cannot observe that throw, so `tests/host-tool.test.ts` validates the
  captured definitions with the installed `assertSupportedJsonSchema`, and a real
  host run remains the gate after touching `src/host/tool.ts`. 0.3.0 only adds
  optional definition fields (`guidance`, `host`); `register(tool)` and the
  `output` contract are unchanged, and `host` stays unset on purpose — these
  tools talk to the browser, not to a selected execution host.
- **The client shell contract moved once — React, not the loader.** The 0.3.0
  shell still installs factories via
  `window.__ModuleLoader__.load({ id, deps, factory, provides, chunk })` (the last
  three are new; a single-file bundle like ours omits them), and the four React
  specifiers our bundle keeps external are still provided by
  `@deepseek-ai/dsh-client-ui-react` — now at **React 19.3.1**, with
  `@tanstack/react-virtual` provided beside them. Our external list is unchanged;
  the components and the tests were what had to follow the runtime (the global
  `IS_REACT_ACT_ENVIRONMENT` flag, React 19 types, `react-test-renderer` 19 —
  which still exports `act`/`create` and prints a one-line deprecation notice
  that `tests/viewer.test.ts` filters). The manifest schema is still
  `manifestVersion: 1` with `dsh.client.platform: "web"`; a **version check** was
  the only thing that refused this plugin on 0.3.0, the manifest itself parsed.
- **The sidebar's viewer registry grew, and its matcher was renamed.** 0.33.0's
  `builtinViewers` was `markdown`, `html`, **`jsonl`**, **`media`**, `code`;
  0.34.0 and 0.35.1 keep that set, and **0.36.0 adds `image`** (the two
  registration tests reserve all six; a test that still expected five would
  fail). Its `matchFileViewer` still derives the extension from the **last** dot
  segment, but esbuild renames that helper to `extOf$1` because a second,
  unrelated `extOf` lives in the media-preview code, so a harness that binds a
  hardcoded `extOf` gets `ReferenceError: extOf$1 is not defined`.
  `tests/registration.test.ts` reads the helper's name out of the shipped
  function and binds whatever it finds — keep it that way. Every method used
  here is unchanged in 0.36.0 and 0.37.0 (`registerFileViewer`, `registerTab`,
  `registerFileAction`, `getSnapshot`, `subscribeState`, `hostRouteUrl`,
  `openFile`, `openTab`); `FileViewerDescriptor` and `FileViewerProps` still
  carry the 0.33.0 fields plus 0.34.0's `nativeKind` on `TabDescriptor`.
  0.34.0 added the `clues` and `windows` faces, `treeToolbarActions` and
  `treeDocks`; 0.36.0 adds no method this plugin calls and moves its extra
  surface into type declarations and the new built-in viewer; 0.37.0 likewise
  adds only internal surface changes (native reveal handling, image viewer,
  editor/viewer recommendations).

## Verifying on a real host

The verified host is **0.4.0-rc.2** (`dsh --version`; installed desktop runtime
reports `0.4.0-rc.2`, `cordis` 4.3.0, Node 24.22.3, React 19.3.1); the manifest
still admits `0.3.0-rc.1` (see above). Unit tests
with a fake ctx cannot see ordering, activation or HTTP behaviour.
The cheap end-to-end check uses a **throwaway** `DSH_HOME` so the user's
`~/.dsh` is never touched. Inside the desktop app `dsh` is not on `PATH`: run the
same CLI through the app binary with
`ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" "$DSH_INSTALL_DIR/lib/bin.js"`.

```sh
export DSH_HOME=/tmp/dsh-verify && mkdir -p "$DSH_HOME"
dsh plugin --profile web add "link:$PWD"        # auto-appends from dsh.bundle.patch
dsh plugin --profile web add dsh-better-sidebar@0.37.0
dsh --profile web --dump-config | grep -A2 dsh-bioviewer   # row composed?
dsh --profile web --no-open --port 59391        # background job; read the token URL
```

Then, with the token exchanged for a cookie:

| Probe | Expected |
| --- | --- |
| `GET /` | 200; `window.__DSH_BOOT__` contains a `dsh-bioviewer` row |
| `GET /plugins/??dsh-bioviewer/client.js&rev=…` | 200, `text/javascript`, ~12.2 MB |
| any `/bioviewer/*` (no cookie) | `401 unauthorized` (text/plain) from the **shell**, which admits every route before its handler — it therefore says nothing about our routes |
| `GET /bioviewer/open?sessionId=x` (cookie) | held **25 s**, then `200 {"ok":true,"value":{"request":null}}` — with a cookie this is the only probe that proves the route registered |
| `GET /bioviewer/open` (no sessionId) | `400` `bad-request` |
| `GET /bioviewer/command?sessionId=x` (cookie) | held **25 s**, then `200 {"ok":true,"value":{"command":null}}` |
| `POST /bioviewer/result` (cookie, malformed body) | `400` `bad-request` |
| `GET /bioviewer/ls?sessionId=x&path=<dir>` (cookie) | `200` one directory level; a missing route answers the SPA's HTML instead of our envelope |
| `GET /bioviewer/ls?sessionId=x` (cookie, no path) | resolves the session cwd |
| `GET /bioviewer/file?sessionId=x&path=<file>` (cookie) | the file's bytes, `maxBytes`-bounded |
| `GET /bioviewer/file?sessionId=x&path=<outside the workspace>` | an error envelope, never a silent empty body |
| `POST /bioviewer/write?sessionId=x&filename=<name>` (cookie, bytes body) | `200`, writes one new file in that session's cwd; a collision gets a numbered name, and `GET` gets `405` |

Kill the job afterwards, delete the temp home, and confirm the user's own GUI is
untouched. Booting a *replacement* server for the user's GUI is never the goal —
this one exists only to exercise the host half and is torn down immediately.

**The client half can be checked on that throwaway host too, without a click.**
The host routes above only prove the host half; a silently unregistered client
(the failure mode contract 7 and the peer range guard against) still answers
them. Point a headless Chrome at the token URL with CDP attached, then watch
`Network.requestWillBeSent`:

```sh
chrome --headless=new --remote-debugging-port=9333 --user-data-dir=/tmp/chrome-cdp about:blank &
# then, over CDP: Network.enable → Page.navigate <token URL> → wait ~35 s
```

Our client half only reaches `active` if `ctx.inject(['betterSidebar'], …)`
resolved *and* `registerAll` found `getSnapshot`/`subscribeState`, so the
appearance of `GET /bioviewer/open?sessionId=…` **and**
`GET /bioviewer/command?sessionId=…` in that request stream — with no
`Runtime.exceptionThrown` and no `Log.entryAdded` error — is proof that the
bundle materialized, the sidebar service was live, and both poll loops started.
That is the check that gated widening the sidebar peer to `<0.38.0`; a full
file-click-to-render pass is still a manual check when the render path itself is
touched.

## Conventions

- **Format identifiers are facts, not choices.** `molstarFormat` values must come
  from Mol\*'s built-in lists (trajectory: `mmcif`, `cifCore`, `pdb`, `pdbqt`,
  `pqr`, `gro`, `xyz`, `lammps_data`, `lammps_traj_data`, `mol`, `sdf`, `mol2`;
  volume: `ccp4`, `dsn6`, `cube`, `dx`, `dscif`; `@molstudio/core` 0.4's
  `VolumeFormat` also accepts `mtz` and `sfcif`, which its crystallography
  engine intercepts in `loadVolume`, and which Mol\* 5.14's volume registry
  also names). Verify against `node_modules/molstar` before adding one.
- **`.data` is a deliberate LAMMPS mapping; `.cif` is not a dscif mapping.**
  MolStudio's picker maps `data` / `lammps` / `lammpsdata` to `lammps_data`, and
  standalone DensityServer CIF is exposed only as `.dscif`; a plain `.cif` stays
  mmCIF. `.lammpstrj` remains the paired coordinate trajectory. MolStudio 0.8's
  `StructureFormat` type lists `lammps_traj_data`, but both `loadStructure` and
  `loadStructureSequence` reject that format string in the shipped scene wasm;
  do not add it to the table until upstream makes it loadable.
- **Styling is token-only.** Consume `--dsw-alias-*` / `--dsw-font-*` / `--ds-*`;
  no hardcoded colors. `tests/theme` does not exist here, so this is on review.
- **`import type {} from "dsh-better-sidebar/client/service"`** is the only
  permitted reference to that package in `src/`. It is erased at build time and
  is what pulls in the `ctx.betterSidebar` type augmentation. Never value-import
  it.
- **Comments explain *why*, and cite the source line** when a behaviour was read
  out of a dependency. Several comments here are load-bearing: they record
  measurements (`extOf` output, `builtinViewers` contents) that cost real time to
  establish.
- Conventional Commits are required (`feat`, `fix`, `docs`, `test`, `chore`, …).
- **`tests/build.test.ts` uses acorn, not the TypeScript compiler API.**
  TypeScript 7.1.2 removed `createSourceFile` / `forEachChild` /
  `isCallExpression` from its JS entry, and `typescript/ast` ships no parser, so
  the exact `require(...)` AST scan is parsed by the test-only `acorn`
  devDependency. Keep this scanner fail-closed: the text scan around it is only
  the over-reporting backstop, and the runtime materialization is the third leg.
  Do not pin TypeScript back to 5.x to recover the old API.
- **`README.md` is Chinese; `README_EN.md` is its English mirror.** Chinese is the
  primary, so a change lands in `README.md` first and `README_EN.md` follows in the
  same commit. They must link to each other, and `tests/readme.test.ts` fails if
  either one stops documenting an extension or a Mol\* reader the format table
  claims, or if the two grow a different number of `##` sections. Add new sections
  to both.
- Add a test next to any behaviour you fix. The suite is fast (~2 s) and is the
  only regression net for the routing rules above.

## Testing notes

- `bun test` imports `.tsx` sources directly — prefer testing the real module
  with a hand-written fake over testing a copy of the logic.
- The verifier's tests in `tests/build.test.ts`, `tests/contract.test.ts` and
  `tests/registration.test.ts` check the **built** artifact and the **installed**
  `dsh-better-sidebar` types. They are the anti-drift net: if the dependency
  changes shape, they fail.
- `tests/build.test.ts` extracts `require()` specifiers from `lib/client.js` and
  cross-checks the static scan against a runtime scan. Its scanner is
  deliberately **fail-closed** (it may over-report, never under-report) — if it
  reports a specifier outside the allowlist, investigate; do not loosen it.
- `tests/molstar-formats.test.ts` asserts every `molstarFormat` in the table is a
  member of Mol\*'s real built-in reader registry. `tsc` cannot check those
  strings, and a wrong one only fails when a user opens a file.
- `tests/agent-opens.test.ts` drives the poll loop with a scripted `fetch`. Its
  `fetchScript` double **must forward `init`** to the scripted answer: a "parked"
  answer only ever settles through the abort signal it is handed, so dropping it
  hangs the loop forever and the test never finishes. Every loop test also carries
  a hard 5 s timeout for the same reason.
- `tests/wasm-asset.test.ts` pins the embedded engine copies to the installed
  `@molstudio/core` (version, byte length, sha256, upstream worker and module
  digests for all seven workers), instantiates all seven modules and asserts a
  few ABI exports each, checks every worker source compiles as a classic script
  and contains no `import.meta`, and proves each factory throws without
  `Worker`/`Blob`. `tests/build.test.ts`'s C4 block then proves the built bundle
  carries each base64 exactly once and no `file:///` or builder path. After a
  MolStudio bump: `bun run sync:molstudio-assets`.
- `tests/host-registry.test.ts` covers the queue semantics, including the race
  where a waiter's timeout already fired but its `finally` has not run yet — the
  request must be **queued**, not handed to that dead waiter (`delivered: true`
  with a lost open is the failure mode this feature must never have).
- `tests/agent-commands.test.ts` covers the analysis round trip: the shared
  parsers (an unrecognised command is dropped, not executed), the registry
  pairing/timeout/eviction/dispose paths, all analysis tool definitions checked with
  `assertSupportedJsonSchema`, and the executor against a fake `CommandStudio`.
  It asserts the payload is small lossless JSON: projecting typed arrays through
  `JSON.stringify` would ship a `Float32Array` as an object keyed `"0"`, `"1"`, …
  and blow the tool result size for no gain. The `trajectory` metric case pins
  the frame cap, 512-point RMSF sampling and omission of the pairwise matrix.
- `tests/fs-route.test.ts` drives the write route with a fake `ctx.fs`:
  create-if-absent retry numbering, traversal rejection, method checking,
  forwarding the session's resolved sandbox policy, fs denials → 403 and the
  missing-policy-service refusal.
  `tests/save-file.test.ts` pins the client `saveFile` prop's URL, Blob body and
  host error envelope. The route is authenticated by the shell like every other
  plugin route; never add an in-handler auth fence.

## Releasing

There is no version-deriving release automation (no release-please): the version
is a human decision in `package.json`. Publishing itself **is** automated, by
`.github/workflows/publish.yml`. `lib/` is gitignored; `prepublishOnly` builds it before
`npm publish`. When a release is wanted, the manual sequence is:

1. `bun run verify:fast` on a clean checkout, plus the full `bun test` suite.
2. Bump `version` in `package.json` and commit it (`chore(release): vX.Y.Z`).
3. Tag and push: `git tag -a vX.Y.Z -m … && git push origin main vX.Y.Z`.
4. Run the **Publish** workflow (Actions → Publish → Run workflow). It re-runs
   `verify:fast`, refuses a HEAD that does not carry `v<version>` (that check is
   why the tag comes first), skips a version that is already on npm, and runs
   `npm publish --provenance`.

   It authenticates with **trusted publishing**, not a token: `id-token: write`
   plus the trusted-publisher entry on npmjs.com, which must name exactly
   `shuuul` / `dsh-bioviewer` / `publish.yml` and no environment. Two
   consequences: renaming or moving the workflow file breaks publishing until
   the npm entry is recreated, and the job needs npm >= 11.5.1 (it installs the
   latest npm to be sure). Manual `npm publish` still works from a machine with a
   token, but produces no provenance.

   The published tarball's `files` list already ships `lib`, `src`, `cordis.patch.yml`,
   `resources/img/icon.png`, `locale/*.json`, `README.md`, `README_EN.md` and `LICENSE`.
   Storefront shots in `docs/screenshots/` and `screenshots.json` are GitHub-only; they are not in the npm tarball. The 1024×1024 PNG is the same DNA-and-protein mark as BioViewer for VS Code and is what Plugin Manager draws; the sidebar draws a different asset on purpose — `resources/img/icon-tab.svg`, the MolStudio mark (a blue organic form with an orange core) from MolStudio. The illustration survives at card size but turns into a speck at the 16–24 px a tab draws, while the geometric mark is built for that slot; both are the same product family, so keep them side by side rather than replacing one with the other.
5. Consumers install with `dsh plugin --profile <name> add dsh-bioviewer@X.Y.Z`.

Two constraints to preserve: the publish workflow must stay `workflow_dispatch`-only
(never on push or tag push), and it must keep using trusted publishing rather than
a long-lived token. Note also the
marketplace manifest rules the plugin already satisfies — `dependencies` /
`peerDependencies` / `optionalDependencies` must never contain the unscoped
`cordis` package, and `scripts` must not contain install-time hooks.
`tests/manifest.test.ts` pins the first of those.
