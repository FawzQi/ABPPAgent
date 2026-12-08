---
type: object
cluster: mitm
universe: live
status: verified
verified_date: 2026-12-08
verified_commit: 35ae1c8
entity: src/main/services/local-llm/ollama-client.ts
---

# Ollama Local LLM Client

Local structured-JSON client (`ollama-client.ts`) targeting Ollama over HTTP (`127.0.0.1:11434`) with `qwen2.5:3b` as default fallback model.

## Why this shape

Provides a zero-cost, offline-capable fallback when Gemini API keys are absent or rate-limited, using Ollama's JSON-schema grammar (`format`) so small 3B models emit valid structured objects.

## Shape

- Defaults: `DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434'` (`:29`), `DEFAULT_OLLAMA_MODEL = 'qwen2.5:3b'` (`:30`).
- Health & structured chat: `resolveOllamaConfig` (`:35`), `checkOllamaHealth` (`:49`), `chatStructured<T>` (`:87`).

Citations: `src/main/services/local-llm/ollama-client.ts:29-30`, `src/main/services/local-llm/ollama-client.ts:49`, `src/main/services/local-llm/ollama-client.ts:87`

## Connected to

- **owns:** Ollama HTTP `/api/chat` + `/api/tags` calls and `OllamaConfig` resolution.
- **owned-by:** [coordinator-client.md](coordinator-client.md).
- **joins:** `src/main/services/local-llm/coordinator-client.ts`.
- **looks-like-but-is-not:** `_archive/file-suggest/src/ai-providers/` (archived file-suggestion providers, not used by the MITM coordinator).

## If you change this

- **Hits:** [coordinator-client.md](coordinator-client.md), `tests/unit/mitm-coordinator.test.ts`, `scripts/bench-decoder.ts`.
- **Does not hit:** Gemini REST calls or Web Chat DOM profiles.

## Surfaces

| Surface | Role |
| :--- | :--- |
| `coordinatorChatStructured` | fallback provider when Gemini fails or `backend === 'ollama'` |
| Local Ollama daemon (`127.0.0.1:11434`) | runtime HTTP target |

## See

- Source: [src/main/services/local-llm/ollama-client.ts](../../../src/main/services/local-llm/ollama-client.ts)
