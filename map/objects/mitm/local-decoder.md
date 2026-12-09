---
type: object
cluster: mitm
universe: live
status: verified
verified_date: 2026-12-10
verified_commit: 8b620d9
entity: src/main/services/agent/local-decoder.ts
---

# Local Response Decoder & Follow-Up Decider

Translates free-form Web Chat Markdown replies into canonical `ToolCall[]` via block extraction + Gated Narrow Decoders, and decides post-execution `finish` vs `follow_up` with budgeted tool results (`local-decoder.ts`).

## Why this shape

Small/fast coordinator models fail on monolithic JSON extraction and corrupt raw source code when regenerating it; replacing code bodies with `[BLOCK_n]` IDs and splitting decoding into narrow parallel gates achieves high accuracy with deterministic hydration.

## Shape

- Block extraction: `extractResponseBlocks` (`:373`), `parseSearchReplaceHunks` (`:279`), `parseUnifiedDiffHunks` (`:292`).
- Decoding entrypoint: `decodeWithLocalLlm` (`:2112`) -> 0 ms explicit finish / deterministic fast-path -> `decodeWithGatedNarrowDecoders` (`:1587`: Gate 1 file-path mapper + `isValidDecodedFilePath` `:1466` + 1x repair, Gate 2 binary bash classifier via `callGeminiDecision` / coordinator fallback, Gate 3 side-action extractor, Gate 4 no-block intent router) -> `upgradePartialOverwritesToPatches`.
- Post-execution: `prepareNaturalToolResults` (`:2463`: verbatim file reads via `isFileReadToolResult` `:2279`, LLM condensation > `MAX_NON_FILE_RESULT_CHARS`, water-filling `MAX_TURN_RESULTS_CHARS`) + `decideFollowUpWithLocalLlm` (`:2512`).

Citations: `src/main/services/agent/local-decoder.ts:373`, `src/main/services/agent/local-decoder.ts:1466`, `src/main/services/agent/local-decoder.ts:1587`, `src/main/services/agent/local-decoder.ts:2112`, `src/main/services/agent/local-decoder.ts:2463`, `src/main/services/agent/local-decoder.ts:2512`

## Connected to

- **owns:** `[BLOCK_n]` extraction, Gates 1–4 schemas, path/diagram/usage filters, tool-result summarizer & water-filling.
- **owned-by:** [orchestrator.md](../runtime/orchestrator.md).
- **joins:** [coordinator-client.md](coordinator-client.md), [decision-client.md](decision-client.md), [budget.md](../runtime/budget.md), `src/main/services/agent/verification.ts`.
- **looks-like-but-is-not:** `ToolCallParser` (`parser.ts`), which parses strict JSON envelopes in mocked unit tests or when the decoder fails.

## If you change this

- **Hits:** `tests/unit/local-decoder.test.ts`, `scripts/bench-decoder.ts`, [processes/agent-turn.md](../../processes/agent-turn.md), [mitm-coordinator.md](mitm-coordinator.md) (imports `extractResponseBlocks`, `sanitizeDecodedPath`, `upgradePartialOverwritesToPatches`).
- **Does not hit:** IPC channels, `SessionRepository`, or Web Chat selector profiles.

## Surfaces

| Surface | Role |
| :--- | :--- |
| `AgentOrchestrator.runLoop` | calls `decodeWithLocalLlm` and `decideFollowUpWithLocalLlm` |
| `scripts/bench-decoder.ts` | live benchmark across Gemini round-robin and Ollama models |

## See

- Source: [src/main/services/agent/local-decoder.ts](../../../src/main/services/agent/local-decoder.ts)
- As-built: [docs/MITM_ARCHITECTURE.md](../../../docs/MITM_ARCHITECTURE.md)
