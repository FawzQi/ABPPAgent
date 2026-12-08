---
type: object
cluster: runtime
universe: live
status: verified
verified_date: 2026-12-08
verified_commit: 35ae1c8
entity: src/main/services/agent/budget.ts
---

# Run Budgets

Centralized hard limits (`budget.ts`) enforced across the agent loop and tool-result formatter to bound run time, turn count, tool count, and prompt payload size.

## Why this shape

Isolated into a zero-dependency module so `orchestrator.ts`, `local-decoder.ts`, and unit tests share exact numeric constants without circular imports.

## Shape

- `MAX_AGENT_TURNS = 80` (`:9`)
- `MAX_AGENT_TOOL_CALLS = 200` (`:10`)
- `MAX_TOOL_RESULT_CHARS = 24_000` (`:11`)
- `MAX_NON_FILE_RESULT_CHARS = 2_000` (`:12`) — threshold for LLM condensation of non-file tool outputs
- `MAX_TURN_RESULTS_CHARS = 80_000` (`:13`) — water-filling turn ceiling
- `MAX_AGENT_RUN_MS = 30 * 60 * 1000` (`:14`)

Citations: `src/main/services/agent/budget.ts:9-14`

## Connected to

- **owns:** exported budget constants.
- **owned-by:** agent runtime subsystem.
- **joins:** [orchestrator.md](orchestrator.md) (re-exports & enforces), [local-decoder.md](../mitm/local-decoder.md) (`prepareNaturalToolResults`).
- **looks-like-but-is-not:** `MAX_CONTEXT_FILE_CHARS` (6,000) / `MAX_TOTAL_CONTEXT_CHARS` (18,000), which live in `mitm-coordinator.ts` for initial escalation only.

## If you change this

- **Hits:** `orchestrator.ts` turn/tool/time gates, `local-decoder.ts` summarization/water-filling, `tests/unit/orchestrator.test.ts`, `tests/unit/local-decoder.test.ts`.
- **Does not hit:** Web Chat DOM timeouts (`SEND_SCRIPT_TIMEOUT_MS` in `prompt-delivery.ts`).

## Surfaces

| Surface | Role |
| :--- | :--- |
| `AgentOrchestrator` | reads & re-exports |
| `local-decoder.ts` | reads `MAX_NON_FILE_RESULT_CHARS`, `MAX_TURN_RESULTS_CHARS` |

## See

- Source: [src/main/services/agent/budget.ts](../../../src/main/services/agent/budget.ts)
