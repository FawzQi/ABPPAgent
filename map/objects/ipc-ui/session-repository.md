---
type: object
cluster: ipc-ui
universe: live
status: verified
verified_date: 2026-12-08
verified_commit: 35ae1c8
entity: src/main/services/db/repository.ts
---

# SessionRepository (JSON Persistence)

File-based session, timeline, and modified-file store (`SessionRepository` in `repository.ts`) using atomic temp-file renames under `getStorageDir()` instead of a SQL database.

## Why this shape

Zero native DB dependencies for Electron packaging and Node unit tests; atomic temp-file renames prevent partial JSON corruption if the app exits mid-write.

## Shape

- Storage directory: `app.getPath('userData')/agent_data`, falling back to `<cwd>/.agent-data` when Electron `app` is unavailable (tests).
- Files: `sessions.json`, `session-defaults.json`, `timeline_<sessionId>.json`, `modified_<sessionId>.json` (plus `custom-prompts.json`, `skills-config.json`, `run_<sessionId>.json` in the same dir).
- Class: `SessionRepository` (`src/main/services/db/repository.ts:13`).

Citations: `src/main/services/db/repository.ts:7`, `src/main/services/db/repository.ts:13`

## Connected to

- **owns:** session metadata, timeline items, modified-file records, session defaults.
- **owned-by:** Electron main process (`src/main/ipc.ts`, `orchestrator.ts`).
- **joins:** [orchestrator.md](../runtime/orchestrator.md), [run-state.md](../runtime/run-state.md), [ipc-bridge.md](ipc-bridge.md).
- **looks-like-but-is-not:** [run-state.md](../runtime/run-state.md) (`run_<sessionId>.json` is the compact agent resume ledger, not the UI timeline).

## If you change this

- **Hits:** `tests/unit/session-persistence.test.ts`, `tests/unit/orchestrator.test.ts` (tests spying on `saveTimelineItem` must also stub `getTimeline`), `src/shared/types.ts`.
- **Does not hit:** `local-decoder.ts` or `coordinator-client.ts`.

## Surfaces

| Surface | Role |
| :--- | :--- |
| `AgentOrchestrator` | reads/writes sessions, timeline items, and modified files |
| `src/main/ipc.ts` | exposes session CRUD & timeline queries to renderer |
| Unit tests | reads/writes `<repo>/.agent-data` |

## See

- Source: [src/main/services/db/repository.ts](../../../src/main/services/db/repository.ts)
- Gotchas: [_shared/testing.md](../../../_shared/testing.md)
