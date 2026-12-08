---
type: process
status: verified
verified_date: 2026-12-08
verified_commit: 35ae1c8
consumes:
  - ../objects/runtime/orchestrator.md
  - ../objects/mitm/mitm-coordinator.md
  - ../objects/mitm/local-decoder.md
  - ../objects/runtime/budget.md
produces:
  - ../objects/runtime/run-state.md
  - ../objects/ipc-ui/session-repository.md
---

# agent-turn

Executes one complete turn of the autonomous agent loop from prompt delivery through response decoding, tool execution, integrity verification, and follow-up/finish decision.

## Input → Movement → Output

Takes `currentPrompt` (or pre-scraped `initialResponse`) and session state inside `AgentOrchestrator.runLoop`. Delivers the prompt to Web Chat, decodes the Markdown reply into `ToolCall[]`, runs guarded local tools + file integrity checks, and asks `decideFollowUpWithLocalLlm` whether to loop or finish. Produces updated `TimelineItem`s, `RunState`, workspace file edits, and either the next `currentPrompt` or a verified `finish` item.

## Why this shape

Separating delivery, decoding, execution, integrity, and follow-up keeps Web Chat in natural prose while enforcing deterministic workspace safety and verification before any run can terminate.

## Steps

1. Check run budgets (`MAX_AGENT_RUN_MS`, `MAX_AGENT_TURNS`, `MAX_AGENT_TOOL_CALLS`) and cooldown pacing (`src/main/services/agent/orchestrator.ts:641-686`).
2. Deliver prompt via `sendToWebChat` and gate on `needsIntervention` / `diagnostic` (`src/main/services/agent/orchestrator.ts:701-838`).
3. Decode response via `decodeWithLocalLlm` (0 ms fast-path or Gated Narrow Decoders, falling back to `ToolCallParser.parse`) (`src/main/services/agent/orchestrator.ts:842-861`, `src/main/services/agent/local-decoder.ts:2089`).
4. Enforce truncated-mutation guard, batch safety, per-call `validateCall`, repetition/reread guards, and `processToolCall` (`src/main/services/agent/orchestrator.ts:877-1388`).
5. Run `checkFileIntegrity` on written/patched files; on failure, loop back with `buildErrorFollowUpPrompt` (`src/main/services/agent/orchestrator.ts:1415-1455`).
6. Run `decideFollowUpWithLocalLlm` (`prepareNaturalToolResults` + deterministic short-circuit or coordinator decision) to either attach verification/self-review and finish, or redact secrets and continue (`src/main/services/agent/orchestrator.ts:1459-1561`).

## If you change this

- **Hits:** `tests/unit/orchestrator.test.ts`, `tests/unit/local-decoder.test.ts`, [../objects/runtime/orchestrator.md](../objects/runtime/orchestrator.md), [../objects/mitm/local-decoder.md](../objects/mitm/local-decoder.md).
- **Does not hit:** IPC channel definitions or Web Chat DOM selector scripts.

## Surfaces

| Surface | Role |
| :--- | :--- |
| `AgentOrchestrator.runLoop` | drives every turn |
| `SessionRepository` | persists timeline and session status updates |

## See

- Objects: [orchestrator](../objects/runtime/orchestrator.md) · [local-decoder](../objects/mitm/local-decoder.md) · [budget](../objects/runtime/budget.md) · [run-state](../objects/runtime/run-state.md)
- Source: [src/main/services/agent/orchestrator.ts](../../src/main/services/agent/orchestrator.ts)
- As-built: [docs/MITM_ARCHITECTURE.md](../../docs/MITM_ARCHITECTURE.md)
