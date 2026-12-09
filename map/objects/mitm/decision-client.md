---
type: object
cluster: mitm
universe: live
status: verified
verified_date: 2026-12-10
verified_commit: 8b620d9
entity: src/main/services/local-llm/decision-client.ts
---

# Gemini Decision Client

Lightweight structured-decision client (`decision-client.ts`) calling Google's `/v1beta/decisions` endpoint (`gemini-decision-1`) for fast `noul`, `choice`, and `score` questions.

## Why this shape

Separates binary/scoring classification calls (file relevance scoring, ambiguous bash-block classification) from full JSON-generation calls (`coordinator-client.ts`) so high-frequency classification stays low-latency and returns calibrated confidence scores.

## Shape

- Default model: `DEFAULT_GEMINI_DECISION_MODEL = 'gemini-decision-1'` (`src/main/services/local-llm/decision-client.ts:3`).
- Entrypoint: `callGeminiDecision(request)` (`src/main/services/local-llm/decision-client.ts:59`) resolves API key (`geminiApiKey` -> `GEMINI_API_KEY` -> `ai-settings#getApiKey('google')`) and posts `input` + `questions` (`noul` | `choice` | `score`) with abort/timeout handling.

Citations: `src/main/services/local-llm/decision-client.ts:3`, `src/main/services/local-llm/decision-client.ts:59`

## Connected to

- **owns:** Gemini Decisions HTTP call, `DecisionQuestion`/`DecisionAnswer` types, timeout/abort wiring.
- **owned-by:** MITM subsystem.
- **joins:** [file-selector.md](file-selector.md), [local-decoder.md](local-decoder.md), `src/main/services/agent/ai-settings.ts`.
- **looks-like-but-is-not:** [coordinator-client.md](coordinator-client.md) (which calls `:generateContent` with JSON schemas and falls back to Ollama).

## If you change this

- **Hits:** `tests/unit/decision-file-selector.test.ts`, [file-selector.md](file-selector.md), [local-decoder.md](local-decoder.md) (Gate 2 bash classifier).
- **Does not hit:** `ollama-client.ts` or Web Chat DOM profiles.

## Surfaces

| Surface | Role |
| :--- | :--- |
| `file-selector.ts` | scores BM25 candidate files for Stage 2 context attachment |
| `local-decoder.ts` | classifies ambiguous bash blocks in Gate 2 before falling back to `coordinatorChatStructured` |

## See

- Source: [src/main/services/local-llm/decision-client.ts](../../../src/main/services/local-llm/decision-client.ts)
- As-built: [docs/MITM_ARCHITECTURE.md](../../../docs/MITM_ARCHITECTURE.md)
