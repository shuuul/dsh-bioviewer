# Tracked execution specs

Copy [000-template.md](000-template.md) when work needs coordinated workstreams,
explicit acceptance evidence, or a handoff. Specs record execution, not permanent APIs.

## Active specs

| Spec | Status | Outcome |
| --- | --- | --- |
## Archived specs

| Spec | Completed | Outcome |
| --- | --- | --- |
| [001 — Historical verification migration](archive/001-historical-verification-migration.md) | 2026-10-29 | Preserve revision 7 evidence, not certify unfinished UI checks. |
| [002 — Loader fixes and spec migration](archive/002-loader-fixes-and-spec-migration.md) | 2026-10-29 | Loader fixes, scoped WebGL acceptance and tracked-spec gate. |
| [003 — Marketplace listing and product screenshots](archive/003-marketplace-listing.md) | 2026-10-30 | Shared BioViewer logo, App Store-style shots, public GitHub topics, catalog PRs. |
| [004 — DSH 0.2.2-rc.1 compatibility migration](archive/004-dsh-022-rc1-compat.md) | 2026-11-04 | Move manifests/peers/engines to 0.2.2-rc.1, single-cordis typecheck, anti-drift tests, real-host verify. |
| [005 — Upstream bump: dsh-better-sidebar 0.30.1 and MolStudio 0.1.5](archive/005-upstream-sidebar-0301.md) | 2026-11-05 | Bump the sidebar peer line, remove the single-cordis workaround, take MolStudio 0.1.5's snapshot flush, real-host verify. |
| [006 — Upstream bump: MolStudio 0.1.6 wasm surface engine](archive/006-molstudio-016-wasm.md) | 2026-11-09 | Ship the 0.1.6 wasm isosurface engine in the client bundle, measure 0.1.5 vs 0.1.6 end to end and the kernel in isolation. |
| [007 — Upstream bump: MolStudio 0.1.7 pipeline and downsample work](archive/007-molstudio-017-wasm-pipeline.md) | 2026-11-09 | 0.1.7 wiring is real; open time on periodic maps does not beat 0.1.5. Keep wiring; 0.1.8 is the fix. |
| [008 — Upstream bump: MolStudio 0.1.8 GPU path](archive/008-molstudio-018-gpu-path.md) | 2026-11-09 | 0.1.8 bump; hardware GPU 0.1.5 vs shipped; 300³ solid open at parity, iso-drag ~17 ms |
| [009 — Upstream bump: MolStudio 0.1.9](archive/009-molstudio-019-upgrade.md) | 2026-11-10 | 0.1.9 bump; assets re-synced (55,105 B); two consumer fixes: stuck `opening` mark on dispatch failure, error card + remount retry on failed studio creation. |
| [010 — Upstream bump: MolStudio 0.3.5, sidebar 0.33.0, DSH 0.2.2-rc.5](archive/010-dsh-022-rc5-molstudio-035.md) | 2026-12-08 | Bump the three upstreams; embed and wire all four MolStudio wasm engines (client 6.8 MiB). |
| [011 — Agent analysis tools: measure and align on the live studio](archive/011-agent-analysis-tools.md) | 2026-12-08 | `bio_measure` / `bio_align` round trip into the live studio; geometry and q-score returned live, and two silent transport bugs were pinned on the way. |
| [012 — Native MolStudio tabs: one workspace surface in the sidebar](archive/012-native-molstudio-tabs.md) | 2026-12-08 | One sidebar tab hosting `StudioWorkspace`; two opens became two MolStudio tabs beside the seeded one, which was replaced. |
| [013 — Upstream bump: MolStudio 0.4.0 crystallography and trajectory analysis](archive/013-molstudio-040-crystallography-trajectory.md) | 2026-12-21 | MolStudio 0.4.0 deps and five embedded engines; MTZ/SF-CIF/X-ray loading, `bio_measure` trajectory metric, docs sync, throwaway host verified; 494 tests pass. |
| [014 — New DSH interfaces from MolStudio 0.8](archive/014-new-dsh-bio-capabilities.md) | 2027-01-01 | MolViewSpec, extended formats, 11 tools/6 routes, bounded analysis/docking/crosslinks/sequence and sandbox-aware workspace saves; 517 tests pass. |

## Lifecycle and ownership

- `Draft` and `Active` live here; `Completed` lives in `archive/`. Blocking belongs
  to a workstream (`Pending`, `Claimed`, `In progress`, `Blocked`, `Done`), not a fourth status.
- Reserve the next continuous three-digit ID across both directories and index an
  Active spec before parallel implementation. Never reuse, renumber, or delete IDs.
- The coordinator owns frontmatter, scope, cross-workstream decisions, index and
  closeout. Workers claim stable workstream rows and append dated handoffs; do not
  rewrite someone else's evidence.
- Run `bun run check:specs` and `bun test tests/specs.test.ts` before and after
  archiving. Satisfy each success criterion or record its explicit removal decision;
  sync durable behavior to code, tests, docs and the nearest `AGENTS.md` first.
- Record commands/results, completion summary and any final experiment Git refs
  under Documentation sync. Set `Completed`, update the date, move the unchanged
  filename to `archive/`, and move the index row in the same change. Keep tables
  ascending numerically and link every formal spec exactly once.
- Evidence artifacts live under `archive/evidence/`, outside the formal spec namespace.
  Preserve historical artifacts byte-for-byte; historical PASS is not current acceptance.
