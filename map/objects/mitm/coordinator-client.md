---
type: object
cluster: mitm
universe: live
status: verified
verified_date: 2026-12-08
verified_commit: 35ae1c8
entity: src/main/services/local-llm/coordinator-client.ts
---

# Coordinator LLM Client

Unified structured-JSON transport (`coordinator-client.ts`) that routes MITM calls to Gemini Flash-Lite in round-robin order and falls back directly to local Ollama on failure or missing API key.

## Why this shape

Single-model free-tier Gemini hits 15 RPM `429` bursts during parallel decoder gates; alternating across two independent Flash-Lite quota buckets doubles effective throughput while keeping offline Ollama fallback automatic.

## Shape

- Pool: `GEMINI_ROUND_ROBIN_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']` (`:37`).
- Candidate ordering: `resolveGeminiCandidateOrder` (`:48`) rotates start index each call unless `explicitModel` / `ABPP_COORDINATOR_MODEL` is set.
- Entrypoint: `coordinatorChatStructured<T>` (`:208`) resolves `backend` (`auto` | `gemini` | `ollama`), converts JSON Schema via `toGeminiSchema` (`:75`), retries retryable HTTP/timeout errors (`429`/`503`/`500`/`404`) across the pool, then falls back directly to `ollama-client.ts#chatStructured`.

Citations: `src/main/services/local-llm/coordinator-client.ts:37`, `src/main/services/local-llm/coordinator-client.ts:48`, `src/main/services/local-llm/coordinator-client.ts:75`, `src/main/services/local-llm/coordinator-client.ts:208`

## Connected to

- **owns:** Gemini REST structured call, schema translation, round-robin counter, retry/fallback policy.
- **owned-by:** MITM subsystem.
- **joins:** [ollama-client.md](ollama-client.md), `src/main/services/agent/ai-settings.ts` (`getApiKey('google')`).
- **looks-like-but-is-not:** `src/main/services/web-chat/` (which automates browser DOM for the heavy coding LLM).

## If you change this

- **Hits:** `tests/unit/mitm-coordinator.test.ts`, [mitm-coordinator.md](mitm-coordinator.md), [local-decoder.md](local-decoder.md), `scripts/bench-decoder.ts`.
- **Does not hit:** `AgentOrchestrator` loop structure or Electron IPC.

## Surfaces

| Surface | Role |
| :--- | :--- |
| `mitm-coordinator.ts` / `local-decoder.ts` | calls `coordinatorChatStructured` for all MITM JSON gates |
| Env vars (`GEMINI_API_KEY`, `ABPP_COORDINATOR_BACKEND`, `ABPP_COORDINATOR_MODEL`) | runtime override |

## See

- Source: [src/main/services/local-llm/coordinator-client.ts](../../../src/main/services/local-llm/coordinator-client.ts)
