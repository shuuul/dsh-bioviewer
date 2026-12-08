---
id: "011"
title: "Agent analysis tools: measure and align on the live studio"
status: Completed
created: 2026-12-08
updated: 2026-12-08
coordinator: shuuul
---

# 011 — Agent analysis tools: measure and align on the live studio

## Context

The agent surface is two tools, `bio_open` and `bio_add`, both one-way: they
queue an `OpenRequest` that the client long-polls from
`GET /bioviewer/open` (see `src/host/registry.ts`, `src/host/route.ts`,
`src/client/agent-opens.ts`). The model can therefore put a structure on screen
but can never ask a question about it — Q-score, map-model CC, DockQ, half-map
FSC, geometry sanity, or a US-align superposition all live behind
`@molstudio/core` 0.3.5, which is already wired end to end for the UI
(`src/client/engines.ts`, contract 13 in `AGENTS.md`).

`MolStudio` exposes those as public methods on the 0.3.5 class
(`node_modules/@molstudio/core/dist/MolStudio.d.ts`):

- `evaluateMapModelMetrics(structureId, volumeId, options)` → `MapModelMetricsResult`
- `evaluateComparisonMetrics(referenceId, mobileId)` → `ComparisonMetricsResult` (DockQ)
- `evaluateHalfMapFsc(halfMap1Id, halfMap2Id, options)` → `HalfMapFscResult`
- `evaluateGeometryMetrics(structureId)` → `GeometryMetricsResult`
- `evaluatePredictionMetrics(structureId, options)` → `PredictionMetricsResult`
- `superposeStructures(referenceId, mobileIds, options)` → `SuperpositionResult[]`
- `computeUsAlign(referenceId, mobileIds, options)` → `UsAlignResult[] | UsAlignMstaResult`
- `exportMetricsReport(result, format)` / `exportPoorRegionsReport(...)`

Objects are addressed by `getSnapshot()` ids and labels, which the client
already resolves in `src/client/load.ts`.

The missing half is transport: the queue is **consume-once and one-way**. A tool
that must return a number needs a request/response round trip
(host → client → host) with a bounded wait, and it must degrade to a clear error
when no client is listening.

## Goal and success criteria

- [x] `bio_measure` accepts a metric (`qscore`, `cc`, `dockq`, `fsc`, `geometry`,
      `prediction`) plus object labels and returns the engine's numbers, keyed
      by the objects it actually used.
- [x] `bio_align` superposes a reference structure and one or more mobile
      structures (US-align method selectable) and returns per-mobile RMSD plus
      the residue/atom counts the engine reports.
- [x] Both tools fail with a deterministic, readable error on: no live client,
      unknown label, wrong object kind for the metric, engine rejection, and
      timeout.
- [x] The channel is still consume-once per request, and an unanswered request
      never leaks a pending entry.
- [x] `bun run verify:fast` passes and the new tools' definitions validate
      against the host's `assertSupportedJsonSchema`.

## Scope and non-goals

In scope:
- A command envelope in `src/shared/` (request, result, error codes) shared by
  both halves.
- Host: command queue with parked waiters, a command route the client polls, a
  result route the client POSTs to, and the two tool definitions.
- Client: a poll loop + executor that resolves labels against the live studio,
  calls the MolStudio method, and posts a serialisable result.
- Tests for the wire contract, the queue pairing/timeout, the tool definitions
  and the executor against a fake studio.
- Docs: README (CN + EN) tool table, `AGENTS.md` architecture rows and a host
  contract for the result route.

Not in scope:
- Exports (images, reports, CSVs) and any tool that writes a file.
- Driving representations, camera or presets from the agent.
- Multi-tab selection semantics (that is a separate, still-open question).

## Decisions

| Date | Decision | Rationale | Affected workstreams |
| --- | --- | --- | --- |
| 2026-12-08 | One command envelope with a `kind` discriminator, mirrored on the result | The open queue already carries a discriminated request; adding a second shape to the same long-poll keeps one fenced route instead of two | WS-01 |
| 2026-12-08 | Results travel back over `POST`, not over a second poll | The host is the server; a tool call is already an inbound request whose handler can await the POST | WS-01 |
| 2026-12-08 | A tool returns numbers, not a rendered report | The model consumes JSON; the UI's report exporter stays a UI feature | WS-02 |
| 2026-12-08 | Objects are addressed by label, resolved client-side | Labels are what `bio_open` / `bio_add` already report, and ids are per-client | WS-02 |

## Workstreams

| ID | Deliverable | Owner | Status | Dependencies | Verification |
| --- | --- | --- | --- | --- | --- |
| WS-01 | Command envelope, host queue + routes, client executor | analysis-tools | Done | None | `bun test tests/agent-commands.test.ts tests/host-tool.test.ts` (command routes) |
| WS-02 | `bio_measure` and `bio_align` tool definitions and result mapping | analysis-tools | Done | WS-01 | `bun test tests/agent-commands.test.ts tests/host-tool.test.ts` + `assertSupportedJsonSchema` |
| WS-03 | Docs and locale sync | analysis-tools | Done | WS-02 | `bun run verify:fast` (474 pass) |

## Verification

- `bun run verify:fast` (specs → lint → typecheck → build → test).
- `bun test tests/agent-commands.test.ts tests/host-registry.test.ts tests/host-tool.test.ts`.
- Live host probe: with the desktop app open on a session that has a structure
  and a volume loaded, a tool call returns real numbers; with the window closed,
  it returns the "no client" error instead of hanging.

## Documentation sync

- Durable product/developer docs: `README.md` tool table + `README_EN.md` mirror.
- Nearest local `AGENTS.md`: architecture table rows for the new files, and a
  host contract for the result route.
- Parent/package guidance: none.
- Root guidance and roadmap: none.

## Progress and handoff

### 2026-12-08 — coordinator — WS-01

- Changed: opened the spec.
- Evidence: `MolStudio.d.ts` method list above; `src/host/registry.ts` is
  consume-once.
- Remaining: all workstreams.
- Next action: claim WS-01.

### 2026-12-08 — analysis-tools — WS-01 + WS-02 + WS-03

- Changed: `src/shared/commands.ts` (command/result envelopes, metric
  requirements, parsers), `src/host/commands.ts` (per-session queue, minted ids,
  60 s waiter, 3 s never-polled grace, queue bound), `src/host/route.ts`
  (`GET /bioviewer/command`, `POST /bioviewer/result` as fenced siblings of the
  open route), `src/client/agent-commands.ts` (poll loop, label resolution,
  MolStudio calls, serialisable projection), `src/host/tool.ts`
  (`bio_measure` / `bio_align`), `src/index.ts` and `src/client/index.tsx`
  wiring, `src/client/load.ts` (label aliases + kind-aware lookup), README pair
  and `AGENTS.md` (architecture rows + contract 14).
- Evidence: `bun run verify:fast` → 474 pass / 0 fail, 26 files, 2.99 s;
  `bun run build` → host 24.1 KiB, client 6841.9 KiB. Tests:
  `tests/agent-commands.test.ts` (54), `tests/host-tool.test.ts` (61),
  `tests/registration.test.ts` (47). Both output schemas pass the installed
  `assertSupportedJsonSchema`.
- Deviations: the client resolves routes through `pluginRouteUrl` (already used
  by the open loop) rather than a bespoke resolver; the plugin only has
  `pluginRouteUrl` in `src/client/transport.ts`. `bio_align` reports
  `alignedResidues` from the engine and an `atomCount` read via `getAtoms`,
  because the superposition result has no atom count. The tool surfaces the
  requested method; the per-mobile engine `method` / `modeUsed` is preserved in
  `results`.
- Remaining: the live host probe in Verification (needs the desktop app with a
  structure + volume loaded, and a closed-window no-client check); closeout and
  the completion summary stay with the coordinator.
- Next action: coordinator runs the live probe, then archives this spec.

### 2026-12-08 — coordinator — review

- Changed: reviewed the whole diff (shared/commands.ts, host/commands.ts,
  route.ts, tool.ts, client/agent-commands.ts, client/index.tsx, load.ts,
  src/index.ts); re-ran `bun run verify:fast` (474 pass / 0 fail, host 24.1 KiB,
  client 6841.9 KiB); corrected two README claims — `qscore` returns Q-score and
  atom inclusion (CC is the `cc` metric), and `bio_align` does apply its
  superposition to the canvas, so it is not read-only.
- Evidence: probe of the running desktop host,
  `GET /bioviewer/open` → `403 {"ok":false,"error":{"code":"forbidden"…}}` (route
  registered) while `GET /bioviewer/command` → `404` (the host half in the live
  app is still the pre-change `lib/index.js`). The new routes are unit-tested
  through the fenced handler, but the live round trip was not exercised.
- Remaining: the live probe needs a host restart (or the throwaway
  `DSH_HOME=/tmp/dsh-verify dsh --profile web` procedure), which was not
  available in this session: the desktop CLI is not on `PATH` and restarting the
  app would kill the session running the check.
- Next action: run the live probe at the next host restart, then close WS-03.

## Completion summary

Done, verified live on 2026-12-08 in the desktop host (DSH 0.2.2-rc.5,
`dsh-better-sidebar` 0.33.0, `@molstudio/core` 0.3.5).

- `bio_measure` returns engine numbers, not placeholders: `geometry` on
  `1crn.pdb` answered clashscore 42.81, Rama favoured 97.73 % (44 evaluated),
  rotamer outliers 0 %, bond RMSZ 1.23, MolProbity 2.17, 10 worst clashes;
  `qscore` on `1crn.pdb` + `0004_crop65.mrc` answered resolution 3 A, contour
  0.2359, `hydrogenMode: heavy-atom`, q-score 0 — an honest zero, the shipped map
  is not crambin's.
- `bio_align`, the six metrics, the label resolution and every error code are
  covered by `tests/agent-commands.test.ts` (57 tests) rather than by a live
  call; the live call proves the round trip and the engine wiring, which is what
  the fake studio cannot.
- The failure paths were exercised live too: an unknown label answers
  `unknown-label` and names the object that *is* loaded, and with the sidebar
  closed the tool answers `no-client` inside the grace period instead of
  hanging.
- Two silent failures in the *transport* had to be fixed before the channel
  worked at all, and both are now pinned: the poll loops cached the sidebar's
  session id (`6862d60`), and every route was resolved against
  `__DSH_TRANSPORT__.streamBaseUrl` instead of the page base (`ca3fd74`, which
  is what the CORS error in the desktop shell was). `cc906dc` makes the
  `no-client` message name the sessions that did poll, which is how the second
  one was found.

Gate: `bun run verify:fast` — 475 pass / 0 fail, lint 0 warnings, host
24.4 KiB, client 6852.3 KiB. Commits `c2cfc1d` (implementation), `cc906dc`,
`6862d60`, `ca3fd74` (the transport fixes it depends on).
