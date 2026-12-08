---
type: object
cluster: mitm
universe: live
status: verified
verified_date: 2026-12-08
verified_commit: 35ae1c8
entity: src/main/services/agent/mitm-coordinator.ts
---

# MITM Coordinator

Front-door triage, context assembler, and post-mutation file integrity checker (`mitm-coordinator.ts`) that sits between the user task and the Web Chat LLM.

## Why this shape

Avoids burning slow Web Chat turns on trivial local tasks or impossible requests, while front-loading curated files and read-only environment checks when escalating heavy coding tasks.

## Shape

- `triageUserTask` (`:206`): calls `coordinatorChatStructured` with `TRIAGE_SCHEMA` to pick `local_direct` | `escalate_webchat` | `refuse`.
- `materializeDirectCalls` (`:131`): converts up to 6 direct actions (referencing user-pasted `[BLOCK_n]` or inline content <= 2,500 chars) into canonical `ToolCall[]`.
- `runReadOnlyDependencyChecks` (`:296`): runs up to 3 whitelisted (`SAFE_READONLY_DEP_RE`) version checks via `execFileSync` (4 s timeout).
- `assembleEscalationPrompt` (`:325`): packs project tree, dep outputs, up to 5 files (6,000 chars/file, 18,000 total), and `SIMPLE_OUTPUT_FORMAT_HINT`.
- `checkFileIntegrity` (`:390`) & `buildErrorFollowUpPrompt` (`:445`): validates non-empty, `.json`, `.html`, `.py` (`py_compile`), `.js` (`node --check`).

Citations: `src/main/services/agent/mitm-coordinator.ts:131`, `src/main/services/agent/mitm-coordinator.ts:206`, `src/main/services/agent/mitm-coordinator.ts:296`, `src/main/services/agent/mitm-coordinator.ts:325`, `src/main/services/agent/mitm-coordinator.ts:390`

## Connected to

- **owns:** triage prompt/schema, safe read-only dep regex, escalation prompt layout, file integrity checks.
- **owned-by:** [orchestrator.md](../runtime/orchestrator.md).
- **joins:** [coordinator-client.md](coordinator-client.md), [local-decoder.md](local-decoder.md), `src/main/services/agent/base-prompt.ts` (`SIMPLE_OUTPUT_FORMAT_HINT`).
- **looks-like-but-is-not:** [local-decoder.md](local-decoder.md) (decodes *after* Web Chat replies; `mitm-coordinator` runs *before* Web Chat and on file integrity).

## If you change this

- **Hits:** `tests/unit/mitm-coordinator.test.ts`, `orchestrator.ts` Stage 1 & Stage 4.5, [processes/mitm-triage-escalate.md](../../processes/mitm-triage-escalate.md).
- **Does not hit:** `src/main/services/web-chat/**` or renderer UI.

## Surfaces

| Surface | Role |
| :--- | :--- |
| `AgentOrchestrator.runLoop` | invokes triage before loop and integrity checks after writes |
| Unit tests (`tests/unit/mitm-coordinator.test.ts`) | tests triage routing, dep safety, escalation, integrity |

## See

- Source: [src/main/services/agent/mitm-coordinator.ts](../../../src/main/services/agent/mitm-coordinator.ts)
- As-built: [docs/MITM_ARCHITECTURE.md](../../../docs/MITM_ARCHITECTURE.md)
