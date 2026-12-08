---
id: "011"
title: "Agent analysis tools: measure and align on the live studio"
status: Active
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

- [ ] `bio_measure` accepts a metric (`qscore`, `cc`, `dockq`, `fsc`, `geometry`,
      `prediction`) plus object labels and returns the engine's numbers, keyed
      by the objects it actually used.
- [ ] `bio_align` superposes a reference structure and one or more mobile
      structures (US-align method selectable) and returns per-mobile RMSD plus
      the residue/atom counts the engine reports.
- [ ] Both tools fail with a deterministic, readable error on: no live client,
      unknown label, wrong object kind for the metric, engine rejection, and
      timeout.
- [ ] The channel is still consume-once per request, and an unanswered request
      never leaks a pending entry.
- [ ] `bun run verify:fast` passes and the new tools' definitions validate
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
| WS-01 | Command envelope, host queue + routes, client executor | Unassigned | Pending | None | `bun test tests/agent-commands.test.ts tests/host-route.test.ts` |
| WS-02 | `bio_measure` and `bio_align` tool definitions and result mapping | Unassigned | Pending | WS-01 | `bun test tests/host-tool.test.ts` + `assertSupportedJsonSchema` |
| WS-03 | Docs and locale sync | Unassigned | Pending | WS-02 | `bun run verify:fast` |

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

## Completion summary

Filled when the workstreams close; this spec is Active.
