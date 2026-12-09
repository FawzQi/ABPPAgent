---
type: object
cluster: runtime
universe: live
status: verified
verified_date: 2026-12-10
verified_commit: 8b620d9
entity: src/main/services/agent/orchestrator.ts
---

# AgentOrchestrator

The sole autonomous agent loop (`AgentOrchestrator` in `orchestrator.ts`) that coordinates user messages, MITM triage, Web Chat turns, response decoding, tool execution, integrity checks, and verification-gated completion.

## Why this shape

Centralizes concurrency (`KeyedLock` + FIFO `pendingMessages`), pacing cooldowns, budgets, and safety guards in one class so no secondary loop can bypass permissions, path validation, or completion verification.

## Shape

- Entry: `handleUserMessage` (`src/main/services/agent/orchestrator.ts:278`) acquires session lock, expands `/plan` or skills, builds project tree, resumes durable `RunState`, and calls `runLoop`.
- Main loop: `runLoop` (`src/main/services/agent/orchestrator.ts:500`) runs Stage 1 triage / `selectRelevantFilesWithDecision` (`:540`, `:682`), Web Chat turn loop (`:727`), response decoding, batch/call guards (`:1307`–`:1454`), `checkFileIntegrity` (`:1533`), and `decideFollowUpWithLocalLlm`.
- Tool dispatch: `processToolCall` (`src/main/services/agent/orchestrator.ts:1672`) evaluates `PermissionGateway`, computes diffs, executes tools, and records timeline results.

Citations: `src/main/services/agent/orchestrator.ts:245`, `src/main/services/agent/orchestrator.ts:278`, `src/main/services/agent/orchestrator.ts:500`, `src/main/services/agent/orchestrator.ts:1672`

## Connected to

- **owns:** active session abort controllers, per-session lock, pending approval/input resolvers, message queue.
- **owned-by:** IPC layer (`src/main/ipc.ts`).
- **joins:** [mitm-coordinator.md](../mitm/mitm-coordinator.md), [file-selector.md](../mitm/file-selector.md), [local-decoder.md](../mitm/local-decoder.md), [web-chat-service.md](../webchat/web-chat-service.md), [run-state.md](run-state.md), [budget.md](budget.md), [workspace-state-permissions.md](workspace-state-permissions.md), [session-repository.md](../ipc-ui/session-repository.md).
- **looks-like-but-is-not:** `ToolCallParser` (`parser.ts`, legacy/fallback deterministic JSON parser — not the loop driver).

## If you change this

- **Hits:** `tests/unit/orchestrator.test.ts`, `tests/unit/steering.test.ts`, [processes/agent-turn.md](../../processes/agent-turn.md), [processes/tool-execution.md](../../processes/tool-execution.md).
- **Does not hit:** Web Chat DOM selector scripts (`src/main/services/web-chat/profiles/*.ts`) or renderer components unless `TimelineItem` / `Session` shapes change.

## Surfaces

| Surface | Role |
| :--- | :--- |
| Main process (`src/main/ipc.ts`) | calls `handleUserMessage`, `abortAgent`, approval/input resolvers |
| Unit tests (`tests/unit/orchestrator.test.ts`) | injects `modelTurn`, `localDecoder`, `localFollowUpDecider`, `mitmTriage` |

## See

- Source: [src/main/services/agent/orchestrator.ts](../../../src/main/services/agent/orchestrator.ts)
- As-built: [docs/MITM_ARCHITECTURE.md](../../../docs/MITM_ARCHITECTURE.md)
