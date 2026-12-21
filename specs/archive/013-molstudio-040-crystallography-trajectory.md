---
id: "013"
title: "Upstream bump: MolStudio 0.4.0 crystallography and trajectory analysis"
status: Completed
created: 2026-12-21
updated: 2026-12-21
coordinator: "lead"
---

# 013 — Upstream bump: MolStudio 0.4.0 crystallography and trajectory analysis

## Context

`@molstudio/core` and `@molstudio/react` are published at **0.4.0** (the
checkout was on 0.3.6 before this spec). The release adds a fifth wasm engine
(`molstudio-crystallography.wasm`), renames the VESPER wasm/worker/option to
**FlashVESPER**, adds crystallography loading (`loadMtz`, `loadStructureFactors`,
`loadXrayDensity`), and adds per-trajectory analysis (`analyzeTrajectory` with
RMSD, radius of gyration, RMSF and pairwise RMSD), alongside UI features that
ship with `@molstudio/react`: Coot view preset, symmetry mates, 3D residue
labels, dual-contour and sphere-carved volumes, trajectory plots, an expanded
metrics dashboard, export dialogs, and responsive layout.

The desktop runtime is **DSH 0.3.0-rc.4** (cordis 4.2.1, Node 24.22.3); the
checkout tested against 0.3.0-rc.2 / cordis 4.2.0 at the start. `dsh-better-sidebar`
stays at 0.35.1 (currently the latest). The 0.3.0-rc.4 package's upgrade guide
contains no new entries after rc.2, and the plugin's host contracts still apply.

## Goal and success criteria

- [x] Dependencies refreshed: `@molstudio/core`/`@molstudio/react` `^0.4.0`,
      DSH devDependencies `^0.3.0-rc.4`, cordis devDependency `^4.2.1`, tooling
      bumps, Bun 1.5.0 aligned across `packageManager`, CI, publish workflow.
- [x] All five MolStudio wasm engines and six workers embedded and wired:
      surface, metrics, trajectory, renamed FlashVESPER (wasm + CPU worker) and
      the new crystallography engine; `STUDIO_OPTIONS` passes every engine to
      `<Studio>` and `<StudioWorkspace>`.
- [x] Plugin supports the new crystallography file formats (`.mtz`, `.sfcif`,
      `.sf`, plus `.sf.cif`) with label-aware reload replacement, and the
      X-ray density database source (`xray:<pdbId>`) alongside `pdb:`,
      `alphafold:` and `emdb:`.
- [x] `bio_measure` gains a `trajectory` metric backed by
      `MolStudio.analyzeTrajectory`, returning bounded summary arrays (RMSD,
      Rg, RMSF, times) without shipping a whole pairwise matrix.
- [x] Docs synced everywhere: `README.md`, `README_EN.md`, `AGENTS.md`,
      `locale/*.json`, `src/client/copy.ts`, tool descriptions, `samples/README.md`,
      plus this spec and its index. Every format/reader test passes.
- [x] `bun run verify:fast` passes, including the embedded-asset, build,
      contract, registration, format and load tests.

## Scope and non-goals

In scope:
- Dependency bump and asset sync (five wasm modules, six workers).
- Engine wiring and tests (`src/client/engines.ts`,
  `scripts/sync-molstudio-assets.ts`, `tests/wasm-asset.test.ts`,
  `tests/build.test.ts`).
- Format table and loader support for MTZ/SF-CIF and X-ray density, including
  replacement rules and agent-open grammar.
- New `bio_measure` trajectory metric and its contract/tests.
- Durable documentation updates for new MolStudio capabilities.

Not in scope:
- Editing `@molstudio/core` or `@molstudio/react` themselves.
- Building plugin-specific UI for export dialogs, camera controls, plugins,
  volume grids or scene recipes beyond what the shipped React UI already provides.
- A release version bump or publishing.

## Decisions

| Date | Decision | Rationale | Affected workstreams |
| --- | --- | --- | --- |
| 2026-12-21 | Keep MolStudio asset embedding and add the fifth engine | Packaged default URLs still resolve against `import.meta.url`, which is unavailable in the single classic-script bundle | WS-01 |
| 2026-12-21 | Route MTZ/SF-CIF through `loadVolume` with `mtz`/`sfcif` formats and replace derived labels | MolStudio 0.4 intercepts these formats inside `loadVolume` and emits `base (2Fo-Fc)`/`base (Fo-Fc)` objects; matching only the title would stack duplicates on reload | WS-02 |
| 2026-12-21 | Add `xray` as a database structure source loading `loadXrayDensity(..., { includeStructure: true })` | Reuses the existing database-open pipeline, loading state and tab seed grammar for the new X-ray density feature | WS-02 |
| 2026-12-21 | Expose trajectory analysis as a new `bio_measure` metric | Keeps one measurement tool and lets the model read RMSD/Rg/RMSF from a live trajectory; cap returned samples and omit pairwise matrix | WS-03 |

## Workstreams

| ID | Deliverable | Owner | Status | Dependencies | Verification |
| --- | --- | --- | --- | --- | --- |
| WS-01 | Bump deps, sync 5 wasm/6 workers, wire renamed FlashVESPER + crystallography engines | lead | Done | None | `bun run sync:molstudio-assets`, `bun test tests/wasm-asset.test.ts tests/build.test.ts` |
| WS-02 | Formats `.mtz`/`.sfcif`/`.sf`/`.sf.cif`, label-aware reload, `xray:` database source | lead | Done | WS-01 | `bun test tests/formats.test.ts tests/load.test.ts tests/host-tool.test.ts tests/registration.test.ts` |
| WS-03 | `bio_measure` `trajectory` metric, copy, tool schema | lead | Done | WS-01 | `bun test tests/agent-commands.test.ts tests/host-tool.test.ts tests/copy.test.ts` |
| WS-04 | Docs sync (READMEs, AGENTS, locale, samples), full gate, live host check, archive spec | lead | Done | WS-01..03 | `bun run verify:fast`, `bun run check:specs`, `bun test tests/specs.test.ts` |

## Verification

- `bun run verify:fast` (2026-12-21): **passed** — specs check, `oxlint --deny-warnings`
  (0 warnings / 0 errors), `tsc --noEmit`, build (`lib/index.js` 28.8 KiB,
  `lib/client.js` 7275.7 KiB) and `bun test`: **494 pass / 0 fail**, 4942
  expects, 28 files. The built client registers 2 tabs, 18 viewers and 1 file
  action, covering 27/27 non-gz extensions.
- `bun run sync:molstudio-assets` regenerated from installed `@molstudio/core`
  0.4.0. `tests/wasm-asset.test.ts`: surface 748,956 B, metrics 675,426 B,
  trajectory 198,266 B, flashvesper 613,174 B (plus its CPU worker),
  crystallography 130,264 B; all five modules instantiate, all six worker
  sources compile as classic scripts, `STUDIO_OPTIONS` carries exactly five
  engine options. `tests/build.test.ts` proves each wasm is embedded once and
  no build-machine path leaks.
- Formats/load tests cover `mtz`, `sfcif`, `sf`, `*.sf.cif`, `.gz`, MTZ/SF-CIF
  reload replacement using the derived channel labels, and X-ray structure +
  map kinds. Agent tests cover the `xray:` / `xray-density:` targets,
  `bio_measure` `trajectory`, the 200-frame cap, 512-point RMSF sampling and
  omitted pairwise matrix; `tests/readme.test.ts`, `tests/copy.test.ts` and
  `tests/manifest.test.ts` pass after the docs/metadata sync.
- Live throwaway host: DSH `0.3.0-rc.4` CLI from the installed desktop app,
  `DSH_HOME=/tmp/dsh-verify-013`, plugin `link:` + `dsh-better-sidebar@0.35.1`.
  `GET /` 200 (52,639 B, boot includes `dsh-bioviewer`); client asset
  200 `text/javascript` (7,450,399 B); no-cookie `/bioviewer/open` 401;
  missing `sessionId` 400; malformed result POST 400; cookie
  `GET /bioviewer/open?sessionId=x` and `/bioviewer/command?sessionId=x` each
  held ~25.0 s and returned 200 `{"ok":true,...null}`; `ls` (dir and cwd) and
  `file` (README bytes matched) returned 200.
- Live client: headless Chrome 159 at the token URL booted the page
  (`__DSH_BOOT__` present), loaded the plugin bundle, then issued
  `GET /bioviewer/open?sessionId=…` and `GET /bioviewer/command?sessionId=…`,
  both 200 `application/json`, each re-polled after 25 s; zero
  `Runtime.exceptionThrown`, error `Log.entryAdded` or loading failures.
  Host and Chrome jobs were stopped, ports 59413/9334 closed, temp profile
  removed; the user's running GUI at `127.0.0.1:51141` was never touched.
- Not exercised: an interactive click-to-render pass for MTZ/SF-CIF/X-ray
  density, Coot view, trajectory plots or export dialogs. Those are MolStudio
  React UI behaviors and were covered only by type/build/unit tests here.
- `bun run check:specs` passed and `bun test tests/specs.test.ts` passed (55
  tests) both before and after the archive move.

## Documentation sync

- Durable product/developer docs: `README.md`, `README_EN.md`, `AGENTS.md`,
  `locale/en.json`, `locale/zh.json`, `samples/README.md`.
- Nearest local `AGENTS.md`: architecture, contracts 9/12/13/14/16, DSH version
  coupling and testing notes.
- Parent/package guidance: `package.json` description/keywords, scripts, engines
  and peer ranges; `.github/workflows/{ci,publish}.yml` Bun 1.5.0.
- Root guidance and roadmap: `specs/README.md` and this spec.

## Progress and handoff

### 2026-12-21 — lead — open

- Changed: opened this spec.
- Evidence: npm registry metadata shows `@molstudio/core` / `@molstudio/react`
  0.4.0 and DSH 0.3.0-rc.4; installed desktop runtime reports
  `0.3.0-rc.4`, cordis `4.2.1`, Node `24.22.3`.
- Remaining: WS-01..WS-04.
- Next action: bump dependencies and sync assets.

### 2026-12-21 — lead — WS-01..WS-04 implementation

- Changed: deps/lock and CI Bun 1.5.0; five-engine asset sync + `engines.ts`
  (FlashVESPER rename, crystallography engine); `formats.ts` MTZ/SF-CIF plus
  `.sf.cif` detection; X-ray database source and derived-label reload;
  `bio_measure` `trajectory`; copy, tool descriptions, README pair, AGENTS,
  locale, samples README, package metadata; tests.
- Evidence: targeted suites 292 pass before the docs pass; full
  `bun run verify:fast` 494 pass / 0 fail (28 files); live host/client probes
  recorded under Verification.
- Remaining: closeout and archive.
- Next action: close the spec.

### 2026-12-21 — lead — closeout

- Changed: all success criteria checked, workstreams Done, this evidence and
  completion summary filled; spec moved to `specs/archive/`, index row moved
  from Active to Archived; same filename retained.
- Evidence: `bun run check:specs` passed and `bun test tests/specs.test.ts`
  passed (55 tests) before and after the move.
- Remaining: none. The interactive UI pass is a recorded manual follow-up, not
  a claimed result.
- Next action: none.

## Completion summary

MolStudio 0.4.0 support is complete. The plugin embeds and wires all five
engine wasm modules (including the FlashVESPER rename and the new
crystallography engine), loads `.mtz` / `.sfcif` / `.sf` / `*.sf.cif` through
label-aware replacement, accepts `xray:` / `xray-density:` database targets and
exposes `bio_measure({ metric: "trajectory" })` with bounded RMSD/Rg/RMSF
output. Dependencies, Bun toolchain, docs, locale, package metadata and the
spec index are synced. `bun run verify:fast` passed 494 tests, and a throwaway
DSH 0.3.0-rc.4 + better-sidebar 0.35.1 host booted the client and both poll
loops. Interactive rendering of the new UI controls remains a manual follow-up;
no release was bumped or published.
