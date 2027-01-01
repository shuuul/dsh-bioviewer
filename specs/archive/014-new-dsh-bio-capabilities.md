---
id: "014"
title: "New DSH interfaces from MolStudio 0.8"
status: Completed
created: 2027-01-01
updated: 2027-01-01
coordinator: "lead"
---

# 014 — New DSH interfaces from MolStudio 0.8

## Context

MolStudio 0.8 is installed and the viewer is wired, but the plugin still
exposes only the original file formats, four model tools and five host routes.
MolStudio already ships MolViewSpec import, additional structure/volume formats,
SASA/DAQ/interaction/pocket/water/fit/morph analysis, sequence, docking-pose and
crosslink loaders, and a `saveFile` hook. None of these are reachable from DSH.

## Goal and success criteria

- [x] MolViewSpec `.mvsj` / `.mvsx` files open in a viewer and through
      `bio_open` / `bio_add`; adds keep existing objects and replacement removes
      only the objects created by the previous import of that payload.
- [x] Structure formats `pqr` and LAMMPS data (`lammps_data`), and volume
      formats `dsn6`/`brix`, `cube`/`cub`, `dx`/`dxbin`, and density-server CIF
      (`.dscif`) are detected by the file viewer and accepted by the agent open
      path. **Explicitly removed from this criterion:** LAMMPS trajectory data
      (`lammps_traj_data`), because MolStudio 0.8's public `loadStructure` /
      `loadStructureSequence` reject that format at runtime. `.lammpstrj` remains
      the paired coordinate trajectory.
- [x] `bio_analyze` exposes SASA, volume measurement, pockets, water finding,
      water checking and DAQ with bounded JSON results.
- [x] `bio_interactions` detects protein interactions and docking
      receptor/ligand interactions.
- [x] `bio_fit` fits a target to a map; `bio_morph` morphs between two
      structures and reports the summary without unbounded arrays.
- [x] `bio_sequence` loads an ordered multi-file structure sequence.
- [x] Docking poses and crosslinks can be loaded for a live object through
      model tools, preserving file/loader errors and replacing prior results.
- [x] Export surfaces hand `saveFile` to MolStudio and write into the DSH
      workspace through an authenticated host route using `ctx.fs.writeBytes`.
- [x] Both READMEs, AGENTS, locale copy, tests and this spec are updated;
      `bun run verify:fast` passes.

## Scope and non-goals

In scope:
- Shared format/open/command contracts, host tools and routes, client loaders
  and save-file adapter, plus unit and real-host verification.

Not in scope:
- New visual UI beyond the existing MolStudio viewer and its export controls.
- Chemistry/format conversion, remote asset fetching for MolViewSpec, or a
  general-purpose shell/execution tool.
- `lammps_traj_data`: the type exists in MolStudio 0.8, but the shipped scene
  wasm's public loaders reject the string with `Unknown molecular format`.
  The table advertises only `lammps_data` for LAMMPS single structures; the
  paired `.lammpstrj` trajectory path is unchanged. This exclusion is recorded
  in both READMEs and AGENTS.
- A release version bump, tag, push or publication.

## Decisions

| Date | Decision | Rationale | Affected workstreams |
| --- | --- | --- | --- |
| 2027-01-01 | Commands stay label-addressed and results stay bounded JSON. | Matches the existing 60 s round trip and command-result node budget. | WS-02, WS-03 |
| 2027-01-01 | Write exports only under the session workspace by default. | Uses `ctx.fs` containment instead of granting the browser arbitrary host writes. | WS-04 |
| 2027-01-01 | Do not advertise `lammps_traj_data`; document the runtime rejection. | The installed 0.8 wasm strings contain only `lammps_data` / `lammpstrj`, and both public loaders rejected the type-only format string. | WS-01 |
| 2027-01-01 | The write route resolves `ctx.get("sandboxPolicy").resolve({ session })` and passes it to `writeBytes`. | A live host proved omitting the per-call policy defaults to the deployment/process cwd, so a session rooted elsewhere gets `FS_SANDBOX_DENIED` even inside its own workspace. | WS-04 |

## Workstreams

| ID | Deliverable | Owner | Status | Dependencies | Verification |
| --- | --- | --- | --- | --- | --- |
| WS-01 | MolViewSpec and extended formats | lead | Done | None | format/load/open-payload/viewer tests and headless scene smoke |
| WS-02 | Analysis, interaction, fit and morph tools | lead | Done | WS-01 | command/tool/executor tests |
| WS-03 | Sequence, docking and crosslink interfaces | lead | Done | WS-02 | loader/open/tool tests |
| WS-04 | Save-file route and client adapter | lead | Done | None | route/provider tests and throwaway-host writes |
| WS-05 | Documentation and verification | lead | Done | WS-01..04 | verify:fast, spec checks and real host |

## Verification

- `bun run verify:fast` (2027-01-01, final run after the sandbox-policy fix):
  **passed** — spec check, `oxlint --deny-warnings` 0 warnings / 0 errors,
  `tsc --noEmit`, build (`lib/index.js` 50.3 KiB, `lib/client.js` 11918.3 KiB),
  and `bun test`: **517 pass / 0 fail**, 5712 expects, 29 files.
- The built registration coverage is 41 non-gz extensions and 26 viewers
  (including the workspace tab and structure tab in the generated effect list).
- Targeted suites covered the new features: formats, load, open payload,
  registration, host tools, agent commands, fs route and client save-file
  adapter. The final host tool set is 11 tools and 6 routes; all new command
  kinds (`analyze`, `interactions`, `fit`, `morph`, `docking`, `crosslinks`)
  are parsed, dispatched and bounded, with contacts stripping coordinates and
  DAQ typed arrays omitted.
- Real headless scene smoke (`@molstudio/core` 0.8, embedded scene wasm):
  MolViewSpec `.mvsj` import with `clear: false` kept an existing structure;
  a two-frame structure sequence produced one object with `frameCount: 2`;
  `lammps_data` loaded; a valid PQR file loaded; `lammps_traj_data` was
  rejected by both public loaders with `Unknown molecular format` (the reason it
  is excluded above).
- Throwaway host: DSH `0.4.0-rc.2`, `DSH_HOME` under `/tmp`, plugin
  `link:$PWD` plus `dsh-better-sidebar 0.37.0`, port 59391, never the user's
  running GUI at `127.0.0.1:55284`. Headless Chrome 159 loaded the token URL;
  the page issued `GET /bioviewer/open` and `GET /bioviewer/command` for the live
  session with **0 Runtime exceptions and 0 console errors**.
- Throwaway host write probes: `GET /bioviewer/write` → `405`; POST without
  `sessionId` → `400`; traversal filename → `400`; two POSTs of distinct bytes
  under one name → `200` for `name.mvsj` and `name (1).mvsj`, with on-disk bytes
  matching and `GET /bioviewer/file` returning the first body. The first attempt
  exposed `FS_SANDBOX_DENIED` because the route omitted the sandbox policy; after
  the fix and rebuild the same live probes passed. Probe files were removed,
  the temp home/Chrome profile and servers were torn down, and no user GUI was
  restarted.
- Not exercised end-to-end: interactive clicks for each new toolbar/export
  surface, a real docking/crosslink protocol file, and real DSN6/cube/dx/dscif
  map parsing; those paths are covered by registry/format/loader/route/executor
  tests but not by a full browser render of every format.
- `bun run check:specs` passed and `bun test tests/specs.test.ts` passed (55
  tests) before and after moving this spec to `specs/archive/`.

## Documentation sync

- Durable product/developer docs: `README.md`, `README_EN.md`, `AGENTS.md`,
  `src/client/copy.ts`, `locale/en.json`, `locale/zh.json`.
- Nearest local `AGENTS.md`: architecture (11 tools / 6 routes), format table,
  MolViewSpec tracking, sequence contract, extended round-trip commands,
  save-file route/per-session sandbox policy, and testing notes.
- Parent/package guidance: no parent guidance changed; manifest/peers unchanged.
- Root guidance and roadmap: `specs/README.md` and this archived spec.

### Experiment refs

None; no annotated tags or custom refs were created.

## Progress and handoff

### 2027-01-01 — lead — open

- Changed: opened this spec and implemented the shared contract, host tools,
  routes, client loaders/executor and save-file adapter.
- Evidence: targeted suites passed; `bun run verify:fast` passed during
  implementation (516 pass at that point), followed by the live host check.
- Remaining: live host write verification and closeout.
- Next action: verify the new route on a throwaway host.

### 2027-01-01 — lead — WS-04 real-host fix

- Changed: `src/host/fs-route.ts` now resolves the session's sandbox policy and
  passes it as the fifth `writeBytes` argument; it fails closed with `503` when
  a confining filesystem lacks the policy service; `FS_SANDBOX_DENIED` and
  `FS_PERMISSION_DENIED` map to `403`. Added a route test for policy forwarding,
  denial mapping and missing-policy refusal. README pair and AGENTS document the
  sandbox behavior.
- Evidence: before the fix a live POST returned
  `400 {"code":"FS_SANDBOX_DENIED"}` for the session cwd; after the fix two
  live POSTs returned `200` and the numbered collision `200`, with bytes verified
  on disk and through `GET /bioviewer/file`.
- Remaining: final gate and archive.
- Next action: close the spec and commit.

### 2027-01-01 — lead — closeout

- Changed: synchronized docs, added the host/policy regression tests, reran the
  full gate and archived this spec.
- Evidence: final `bun run verify:fast` 517 pass / 0 fail; spec checks 55 pass
  before and after archive move; live probes recorded above.
- Remaining: none in scope.
- Blockers: none.
- Next action: commit the completed work (no tag/push/publication in this spec).

## Completion summary

All success criteria are satisfied except the explicitly removed
`lammps_traj_data` format, which MolStudio 0.8 cannot load through its public
API. The plugin now exposes MolViewSpec, PQR/LAMMPS-data and additional volume
formats; bounded analysis/interaction/fit/morph/docking/crosslink round trips;
ordered structure sequences; and workspace saves through a fenced host route.
The live host test caught and fixed a per-session sandbox-policy bug in the write
route. Docs, tests, AGENTS, README pair and the spec index are synchronized;
final `verify:fast` is green at 517 tests.
