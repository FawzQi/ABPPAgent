---
type: object
cluster: runtime
universe: live
status: verified
verified_date: 2026-12-08
verified_commit: 35ae1c8
entity: src/main/services/agent/run-state.ts
---

# RunState

Durable per-session execution ledger (`run_<sessionId>.json`) managed by `run-state.ts` so paused runs or provider fallbacks resume without replaying full chat history.

## Why this shape

Web Chat sessions can pause on CAPTCHA, rate limits, or provider failures; storing bounded task progress on disk lets `buildResumeBlock` hand off cleanly to another provider or a follow-up turn.

## Shape

- Persistence: atomic JSON at `<storageDir>/run_<sessionId>.json` via `loadRunState` (`:24`), `saveRunState` (`:28`), `updateRunState` (`:34`), `initRunState` (`:51`).
- Bounded compaction: `compactRunState` (`:97`) caps `task` (2,000 chars), `facts` (20), `filesRead` (30), `filesModified` (30), `commands` (15), `openErrors` (8), `nextStep` (600 chars).

Citations: `src/main/services/agent/run-state.ts:24`, `src/main/services/agent/run-state.ts:51`, `src/main/services/agent/run-state.ts:97`

## Connected to

- **owns:** `run_<sessionId>.json` files.
- **owned-by:** [orchestrator.md](orchestrator.md).
- **joins:** [session-repository.md](../ipc-ui/session-repository.md) (shared `getStorageDir()`), `context-builder.ts` (`buildRunStateBlock`, `buildResumeBlock`).
- **looks-like-but-is-not:** `timeline_<sessionId>.json` (UI chat history, not the compact resume ledger).

## If you change this

- **Hits:** `src/shared/types.ts` (`RunState`), `src/main/services/agent/context-builder.ts`, `tests/unit/run-state.test.ts`, `tests/unit/context-builder.test.ts`.
- **Does not hit:** `src/main/services/agent/local-decoder.ts` or renderer Zustand stores.

## Surfaces

| Surface | Role |
| :--- | :--- |
| `AgentOrchestrator` | reads/writes on turn start, pause, fallback, and finish |
| Storage dir (`.agent-data/` in tests) | atomic JSON persistence |

## See

- Source: [src/main/services/agent/run-state.ts](../../../src/main/services/agent/run-state.ts)
