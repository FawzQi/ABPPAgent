---
type: object
cluster: mitm
universe: live
status: verified
verified_date: 2026-12-10
verified_commit: 8b620d9
entity: src/main/services/agent/file-selector.ts
---

# Decision File Selector

Selects relevant workspace files for Stage 2 Web Chat escalation (`file-selector.ts`) by pre-ranking candidate files with local BM25 and scoring their skeletons with `gemini-decision-1`.

## Why this shape

Replaces the archived multi-provider HyDE/Jev pipeline (`_archive/file-suggest/`) with a zero-dependency local BM25 pre-filter + single Gemini Decision scoring call, keeping prompt context tight without extra LLM round-trips.

## Shape

- Tokenization & BM25: `tokenizeForSearch` (`src/main/services/agent/file-selector.ts:76`) and `rankCandidatesWithBm25` (`src/main/services/agent/file-selector.ts:176`) walk up to 600 non-ignored workspace files and extract compact file skeletons.
- Scoring entrypoint: `selectRelevantFilesWithDecision` (`src/main/services/agent/file-selector.ts:255`) calls `callGeminiDecision` to score top candidates and returns up to `maxFiles` relevant relative paths.

Citations: `src/main/services/agent/file-selector.ts:76`, `src/main/services/agent/file-selector.ts:176`, `src/main/services/agent/file-selector.ts:255`

## Connected to

- **owns:** workspace file walker/filter, BM25 scorer, skeleton builder, decision relevance filter.
- **owned-by:** [orchestrator.md](../runtime/orchestrator.md).
- **joins:** [decision-client.md](decision-client.md), [mitm-coordinator.md](mitm-coordinator.md) (merged with triage `neededFiles` before `assembleEscalationPrompt`).
- **looks-like-but-is-not:** `_archive/file-suggest/` (archived legacy `codebase-context` / HyDE / Jev subsystem).

## If you change this

- **Hits:** `tests/unit/decision-file-selector.test.ts`, `orchestrator.ts` Stage 2 file selection, [processes/mitm-triage-escalate.md](../../processes/mitm-triage-escalate.md).
- **Does not hit:** `local-decoder.ts` or Web Chat selector profiles.

## Surfaces

| Surface | Role |
| :--- | :--- |
| `AgentOrchestrator.runLoop` | invokes when File Selector toggle is enabled before Web Chat escalation |
| `Composer.tsx` | toggles `enabled` (`File Selector: ON/OFF`) via `saveFileSuggestionSettings` |

## See

- Source: [src/main/services/agent/file-selector.ts](../../../src/main/services/agent/file-selector.ts)
- As-built: [docs/MITM_ARCHITECTURE.md](../../../docs/MITM_ARCHITECTURE.md)
