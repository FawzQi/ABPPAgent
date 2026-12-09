# Change-Impact Index

Open the listed cards **before** making the change. This index routes; it does not copy waterfalls. If a card and this index disagree, fix the card.

| If you are changing... | Open these cards first | Also check |
| :--- | :--- | :--- |
| **MITM triage, direct local execution, file selection, or escalation prompt** | [mitm-coordinator](../objects/mitm/mitm-coordinator.md) · [file-selector](../objects/mitm/file-selector.md) · [mitm-triage-escalate](../processes/mitm-triage-escalate.md) | `tests/unit/mitm-coordinator.test.ts` · `tests/unit/decision-file-selector.test.ts` |
| **Response decoding, `[BLOCK_n]`, Gates 1–4, or follow-up budgeting** | [local-decoder](../objects/mitm/local-decoder.md) · [budget](../objects/runtime/budget.md) · [agent-turn](../processes/agent-turn.md) | `tests/unit/local-decoder.test.ts` · `scripts/bench-decoder.ts` |
| **Gemini round-robin, `gemini-decision-1`, or Ollama local fallback** | [coordinator-client](../objects/mitm/coordinator-client.md) · [decision-client](../objects/mitm/decision-client.md) · [ollama-client](../objects/mitm/ollama-client.md) | `tests/unit/mitm-coordinator.test.ts` · `tests/unit/decision-file-selector.test.ts` |
| **Agent loop, recovery, verification, or batch rules** | [orchestrator](../objects/runtime/orchestrator.md) · [agent-turn](../processes/agent-turn.md) · [tool-execution](../processes/tool-execution.md) | `tests/unit/orchestrator.test.ts` |
| **Adding or modifying an agent tool** | [workspace-state-permissions](../objects/runtime/workspace-state-permissions.md) · [orchestrator](../objects/runtime/orchestrator.md) | [_shared/conventions.md](../../_shared/conventions.md) (`registry.ts` + dispatch) |
| **Run limits or tool-output char budgets** | [budget](../objects/runtime/budget.md) · [local-decoder](../objects/mitm/local-decoder.md) | `tests/unit/orchestrator.test.ts` · `tests/unit/local-decoder.test.ts` |
| **Web Chat selectors, delivery scripts, or provider fallback** | [web-chat-service](../objects/webchat/web-chat-service.md) · [prompt-delivery](../objects/webchat/prompt-delivery.md) · [provider-health](../objects/webchat/provider-health.md) · [webchat-delivery](../processes/webchat-delivery.md) | [_shared/testing.md](../../_shared/testing.md) (script-string assertions) |
| **IPC channels, preload bridge, or renderer `window.agentApi`** | [ipc-bridge](../objects/ipc-ui/ipc-bridge.md) | [_shared/conventions.md](../../_shared/conventions.md) (5-file IPC sync) · `npm run build` |
| **Session/timeline JSON persistence or resume state** | [session-repository](../objects/ipc-ui/session-repository.md) · [run-state](../objects/runtime/run-state.md) | `tests/unit/session-persistence.test.ts` · `tests/unit/run-state.test.ts` |

## External Consumers (Walked Backwards)

- Confirmed by owner (2026-12-08): **none** outside this repository depend on hardcoded internal paths (`AGENTS.md`, `docs/`, `scripts/`, `_archive/testapi.py`).
