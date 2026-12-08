---
id: "010"
title: "Upstream bump: MolStudio 0.3.5, sidebar 0.33.0, DSH 0.2.2-rc.5"
status: Completed
created: 2026-12-08
updated: 2026-12-08
coordinator: "lead"
---

# 010 — Upstream bump: MolStudio 0.3.5, sidebar 0.33.0, DSH 0.2.2-rc.5

## Context

The desktop app now runs DSH `0.2.2-rc.5`, while this repo targeted `0.2.2-rc.1`.
Three upstreams moved at once:

- `@molstudio/core` / `@molstudio/react` `0.1.9` → `0.3.5`. This is a feature
  release, not a patch: 0.2 added publication export, Blender bundles and
  `@molstudio/render`; 0.3 added live viewport styles, camera motion/views,
  superposition (TM-align, sequence RMSD, US-align suite), pLDDT legends,
  sequence palettes, surface overlays, extract-part, PAE, MD trajectories,
  metrics, VESPER fitting, recipes and `<StudioWorkspace>`. The wasm surface
  engine grew from 55,105 B to 674,683 B because it now also carries the
  US-align kernels. Failed loads still discard their node and reject; snapshots
  still omit pending volume/marker cells (now via `null` filtering in
  `buildObjects`); `getSnapshot()` still flushes a scheduled rebuild; marker
  validation (`validateMarkerSet`) runs before the clone.
- `dsh-better-sidebar` `0.30.1` → `0.33.0`: additive type surface (file/tab
  actions, `multiple` native tabs, `EditorToolbarControls.search`), identical
  `extOf` (last dot segment), identical `HOST_OWNED_EXTS`, and two more built-in
  viewers (`jsonl`, `media`) beside `markdown`/`html`/`code`.
- `@deepseek-ai/*` `0.2.2-rc.1` → `0.2.2-rc.5`; the sidebar's 0.33.0 peers are
  `^0.2.2-rc.2`, which admit rc.5, and the host ships `@deepseek-ai/schemastery`
  3.19.0 (the sidebar's new `>=3.18.5 <4` peer).

Verified before the change: the 0.2.2-rc.5 web shell still installs factories
through `window.__ModuleLoader__.load({ id, factory })`, still ships React
18.3.1, and its seed table still has the same 11 entries, so our external list is
unchanged. `@molstudio/react` 0.3.5 imports only React 18 APIs (`useId`,
`useSyncExternalStore`, `useImperativeHandle`, …); no React 19-only hook appears
in either package's build.

The one consumer-visible consequence of the MolStudio jump: `<Studio>` 0.3
exposes the new engines from its toolbar and enables them from the scene alone
(one structure turns on Metrics, one structure plus one volume turns on Fit map —
exactly what `bio_add` stacks). All four engines resolve their wasm and workers
from `import.meta.url`, which this plugin's classic-script bundle cannot serve,
so the 0.1.9-era "embed only the surface engine" wiring would leave enabled
buttons that always fail.

## Goal and success criteria

- [x] `@molstudio/core` / `@molstudio/react` are `^0.3.5`; `dsh-better-sidebar`
      devDependency is `^0.33.0`; the optional peer spans `>=0.30.0 <0.34.0`;
      every `@deepseek-ai/*` devDependency and the `dsh-tools` peer are
      `^0.2.2-rc.5`.
- [x] All four MolStudio engines (surface, metrics, trajectory, vesper) are
      embedded and wired through `src/client/engines.ts`; the vesper CPU pool
      gets its own worker; `tests/wasm-asset.test.ts` pins every wasm digest,
      worker digest and instantiated ABI.
- [x] The shipped-bundle drift tests still pass against 0.33.0, including the
      renamed extension helper (`extOf$1`) and the new `jsonl`/`media` viewers.
- [x] `AGENTS.md` contracts 9/12/13, the version-coupling section and the real
      host checks describe 0.2.2-rc.5 / 0.33.0 / 0.3.5.
- [x] `README.md` and `README_EN.md` describe the 0.3.5 engines and the current
      DSH floor, and `tests/readme.test.ts` still passes.
- [x] `bun run verify:fast` passes.

## Scope and non-goals

In scope:

- Dependency bump, single-cordis verification, emitting/embedding every wasm
  engine, the consumer fixes the bump demonstrates, durable docs.

Not in scope:

- Changing MolStudio itself (`/Users/shuuul/repo/molstudio`); library defects
  are reported, not patched around.
- New viewer features built on the 0.3 APIs (recipes, workspace tabs, PAE,
  Blender export). They arrive with `<Studio>`; the plugin does not add UI for
  them.
- Plugin version bump / release.
- Regenerating `docs/screenshots/` (needs a live host + Chrome + ffmpeg); the
  storefront shots still show the 0.1.9 chrome and are called out below.

## Decisions

| Date | Decision | Rationale | Affected workstreams |
| --- | --- | --- | --- |
| 2026-12-08 | Embed all four engines, not just the surface one | `<Studio>` enables the metrics/fit buttons from the scene; an unwired engine is an enabled button that always fails, and contract 13's rule is "embedded, never routed" | WS-02 |
| 2026-12-08 | Rewrite `import.meta.url` in bundled workers | A classic worker cannot parse `import.meta`, and Bun folds it away for surface/metrics/trajectory but not for vesper; `new Function` catches the regression at sync time | WS-01 |
| 2026-12-08 | Type `MOLSTUDIO_ENGINES` explicitly | An inferred literal embeds 2.8 MB of base64 in the emitted `.d.ts` and tsc refuses to serialize it (TS7056) | WS-01 |
| 2026-12-08 | Peer floor `>=0.30.0 <0.34.0` | 0.30.1 stays the oldest tested-compatible line; 0.33.0 is the new target; 0.34 is alpha | WS-03 |

## Workstreams

| ID | Deliverable | Owner | Status | Dependencies | Verification |
| --- | --- | --- | --- | --- | --- |
| WS-01 | Bump deps; embed all four engines and their workers | lead | Done | None | `tests/wasm-asset.test.ts`, `tests/build.test.ts` |
| WS-02 | Consumer review against 0.2/0.3 behaviour changes | lead | Done | WS-01 | targeted `bun test` |
| WS-03 | Docs (AGENTS.md, README pair, spec index) | lead | Done | WS-01 | `bun run verify:fast` |

## Verification

- `bun install`: `@molstudio/core@0.3.5`, `@molstudio/react@0.3.5`,
  `dsh-better-sidebar@0.33.0`, `@deepseek-ai/dsh-*@0.2.2-rc.5`; a single
  `@deepseek-ai/cordis@4.1.0` copy, no nested `@deepseek-ai/` closure under
  `node_modules/dsh-better-sidebar/` (the 0.30-era nesting trap does not
  recur).
- `bun run sync:molstudio-assets`: surface 674,683 B, metrics 673,047 B,
  trajectory 217,080 B, vesper 553,489 B; worker bundles 5,209 / 12,702 /
  8,395 / 43,860 / 16,021 B.
- `bun run typecheck`, `bun run lint`: clean.
- `bun run build`: host 10.6 KiB, client **6,818.4 KiB**. Before the four
  engines were embedded the same dependency set built to 4,857.5 KiB, and the
  0.1.9 tree to roughly 3.3 MiB; the four wasm modules add ~2.8 MiB of base64.
- `bun test`: 400 pass, 0 fail.
- `bun run check:specs` and `bun test tests/specs.test.ts`: pass before and
  after archiving.
- Real host: run later through the CLI bundled in the desktop app
  (`/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh`,
  which reports `0.2.2-rc.5`), on a throwaway `DSH_HOME` so the user's profile
  was never booted. `dsh plugin --profile web add "link:$PWD"
  dsh-better-sidebar@0.33.0`, `--dump-config` composed `- id: dsh-bioviewer /
  name: dsh-bioviewer`, the boot payload contained the plugin, and the probes
  matched the expected table exactly (see the addendum below). Before that, the
  same contract had been checked statically: the shell's seed table still has
  the same 11 entries, `__ModuleLoader__` is unchanged, React is still 18.3.1.

### 2026-12-08 — real-host verification (addendum)

Throwaway `DSH_HOME=/tmp/dsh-verify`, old-style profile, torn down afterwards;
the user's own GUI and `~/.dsh` were not booted or modified by this run.

| Probe | Result |
| --- | --- |
| `GET /` | 200; `__DSH_BOOT__` lists `dsh-bioviewer` (twice: row + bundle URL) |
| `GET /plugins/??dsh-bioviewer/client.js&rev=…` | 200, `text/javascript`, **6,982,061 B = 6,818.4 KiB** — the same artifact `bun run build` produced |
| `GET /bioviewer/open?sessionId=x` (no cookie) | **403** `{"ok":false,"error":{"code":"forbidden"}}` — our body, so the route registered |
| `GET /bioviewer/open` (cookie, no sessionId) | 400 `bad-request`, `"sessionId is required"` |
| `GET /bioviewer/open?sessionId=verify-1` (cookie) | held **25.002 s**, then 200 `{"ok":true,"value":{"request":null}}` |

Server log was a single banner line: no activation error, no missing-service
warning, no plugin-load failure. This is the strongest evidence that the
`0.2.2-rc.5` host half applies cleanly and that the 6.8 MiB bundle is what the
loader actually serves.

## Documentation sync

- Durable product/developer docs: `README.md` (Chinese primary),
  `README_EN.md` (mirror), both updated for 0.3.5 and DSH 0.2.2-rc.5.
- Nearest local `AGENTS.md`: contracts 9/12/13, the version-coupling section,
  the real-host probe table (bundle size, host version) and the commands table.
- Parent/package guidance: none outside this repository.
- Root guidance and roadmap: `specs/README.md` index.

### Experiment refs

None; the bump carries no benchmark that needs preserving.

## Progress and handoff

### 2026-12-08 — lead — WS-01

- Changed: `package.json` peers/devDeps; `scripts/sync-molstudio-assets.ts`
  rewritten for four engines and five workers; `src/client/engines.ts` replaces
  `src/client/surface-engine.ts`; `src/client/studio.tsx` and
  `scripts/screenshots/app.tsx` import the new module; generated assets
  regenerated.
- Evidence: sync summary above; `tests/wasm-asset.test.ts` 7 pass.
- Remaining: none.
- Blockers: none.
- Next action: consumer review.

### 2026-12-08 — lead — WS-02

- Changed: `tests/registration.test.ts` derives the matcher's extension helper
  name from the shipped `matchFileViewer` (0.33 renames it to `extOf$1` behind an
  unrelated media `extOf`) and reserves `jsonl`/`media` viewers;
  `tests/contract.test.ts` reserves the same ids.
- Evidence: `bun test` 400 pass. Reviewed 0.2/0.3 behaviour changes with no
  consumer change required: `getSnapshot()` still flushes; pending volume/marker
  cells are still omitted (now `null`-filtered); failed loads still discard and
  reject; `validateMarkerSet` accepts everything `cmm.ts` emits (non-empty
  label, ≥1 marker, finite positions, positive radii, `#rrggbb`); database
  labels (`loadPdb` uppercase, `loadEmdb` `EMD-<n>`, `loadAlphaFoldDb` entry id)
  are unchanged, so the (label, kind) replacement key still holds. `dispose()`
  now aborts in-flight fetches and rejects later loads with "MolStudio has been
  disposed.", which turns a closed-tab `bio_add` from a silent no-op into a
  reported error — the existing `reportError` path covers it.
- Remaining: none.
- Blockers: none.
- Next action: docs.

### 2026-12-08 — lead — WS-03

- Changed: `AGENTS.md`, `README.md`, `README_EN.md`, `specs/README.md`.
- Evidence: `bun run verify:fast`.
- Remaining: none.
- Blockers: none.
- Next action: closeout.

## Completion summary

### 2026-12-08 — closeout addendum: screenshots

The plan listed `docs/screenshots/` as out of scope because the harness needs a
local Chrome and a live page. `bun run screenshots` turned out to be
self-contained (throwaway page served by Bun, Chrome via CDP, ffmpeg), so it was
re-run after closeout: all four shots were regenerated against 0.3.5 and now show
the 0.3 chrome (two-column toolbar grid, surface-overlay switch, per-object
panels, sequence strip) instead of the 0.1.9 layout. No code changed for this; the
scope note above is superseded.

Bumped the three upstreams to the versions the desktop app now runs (DSH
`0.2.2-rc.5`, sidebar `0.33.0`, MolStudio `0.3.5`) and extended the embedded
compute wiring from the surface engine alone to all four MolStudio engines, so
the metrics/fit/align controls `<Studio>` 0.3 now shows are backed by real wasm
instead of a dead `import.meta.url` path. The client bundle grows to 6.8 MiB
because the four modules add ~2.8 MB of base64; that is the cost of keeping the
plugin route-free and offline. Two drift tests needed real fixes rather than
expectation edits: the shipped matcher now calls a renamed extension helper, and
the sidebar registers two more built-in viewers. No library defects found and
none worked around. `bun run verify:fast`: 400 tests, 0 failures. Live host run
not performed (no `dsh` CLI on `PATH`; host half untouched).
