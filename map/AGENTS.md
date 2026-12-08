# ABPPAgent System Map

Walkable edit graph of the ABPPAgent repository. The source tree (`src/`, `tests/`, `scripts/`) is the source of truth; this map cites it and tells you what moves when you edit a module.

## Name Collisions (Product vs Code)

| Product term | Code / File name |
| :--- | :--- |
| Agent loop / Runtime | `AgentOrchestrator` (`src/main/services/agent/orchestrator.ts`) |
| MITM Triage / Escalation | `triageUserTask` + `assembleEscalationPrompt` (`src/main/services/agent/mitm-coordinator.ts`) |
| Response Decoder | `decodeWithLocalLlm` + `decodeWithGatedNarrowDecoders` (`src/main/services/agent/local-decoder.ts`) |
| Coordinator LLM | `coordinatorChatStructured` (`src/main/services/local-llm/coordinator-client.ts` -> Gemini round-robin + Ollama fallback) |
| Web Chat provider | `WebChatProfile` + `sendToWebChat` (`src/main/services/web-chat/`) |
| Session DB | `SessionRepository` (`src/main/services/db/repository.ts` — JSON files, not SQL) |

## Routing

| Question | Go to |
| :--- | :--- |
| How to walk this map, universes, and conventions | [CONTEXT.md](CONTEXT.md) |
| Node types and frontmatter rules | [_meta/schema.md](_meta/schema.md) |
| Browse noun cards by domain cluster | [objects/CONTEXT.md](objects/CONTEXT.md) |
| Trace an end-to-end runtime movement | [processes/agent-turn.md](processes/agent-turn.md) · [processes/mitm-triage-escalate.md](processes/mitm-triage-escalate.md) · [processes/webchat-delivery.md](processes/webchat-delivery.md) · [processes/tool-execution.md](processes/tool-execution.md) |
| Check what a planned edit hits before touching code | [effects/CONTEXT.md](effects/CONTEXT.md) |
| Repo build/test rules | [../_shared/conventions.md](../_shared/conventions.md) · [../_shared/testing.md](../_shared/testing.md) |
