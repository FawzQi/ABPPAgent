---
type: process
status: verified
verified_date: 2026-12-10
verified_commit: 8b620d9
consumes:
  - ../objects/mitm/mitm-coordinator.md
  - ../objects/mitm/file-selector.md
  - ../objects/mitm/coordinator-client.md
  - ../objects/runtime/workspace-state-permissions.md
produces:
  - ../objects/runtime/orchestrator.md
---

# mitm-triage-escalate

Routes a new user task before Web Chat is invoked: refuse impossible tasks, execute light local tasks directly, or assemble curated context for Web Chat escalation.

## Input → Movement → Output

Takes the user's request, workspace root, filtered project tree, and `customTools` capabilities. Calls `triageUserTask` via `coordinatorChatStructured` to choose `refuse`, `local_direct`, or `escalate_webchat`, then either finishes immediately, executes local calls with integrity verification, or builds the escalation prompt. Produces either an immediate `finish` timeline item (0 Web Chat turns) or an enriched `currentPrompt` for `runLoop`.

## Why this shape

Prevents wasting slow Web Chat turns on trivial file/CLI requests while ensuring heavy coding tasks arrive at Web Chat with exact files and OS/tool versions already attached.

## Steps

1. If **Always WebChat** (`alwaysAskWebChat`) is enabled, skip local triage and run `selectRelevantFilesWithDecision` directly (`src/main/services/agent/orchestrator.ts:540`); otherwise extract user-pasted code blocks into `[BLOCK_n]` skeleton and run `triageUserTask` (`src/main/services/agent/mitm-coordinator.ts:206-236`).
2. If `route === 'refuse'` or `local_direct` with `directAnswer`, finish immediately (`src/main/services/agent/orchestrator.ts:610-625`).
3. If `local_direct` with `directCalls`, validate (`:626`) and execute locally (`:637`), then run `checkFileIntegrity` (`:653`); on any failure, auto-escalate with `buildErrorFollowUpPrompt`.
4. If `escalate_webchat`, run whitelisted `runReadOnlyDependencyChecks`, optionally merge `selectRelevantFilesWithDecision` (`src/main/services/agent/orchestrator.ts:682`), pre-register non-truncated files (<= 6,000 bytes) via `recordRead`, and assemble prompt with `SIMPLE_OUTPUT_FORMAT_HINT` (`src/main/services/agent/mitm-coordinator.ts:325`).

## If you change this

- **Hits:** `tests/unit/mitm-coordinator.test.ts`, `orchestrator.ts` Stage 1 block (`:506-638`), [../objects/mitm/mitm-coordinator.md](../objects/mitm/mitm-coordinator.md).
- **Does not hit:** `local-decoder.ts` Gates 1–4 or Web Chat provider profiles.

## Surfaces

| Surface | Role |
| :--- | :--- |
| `AgentOrchestrator.runLoop` | invokes once per user message before the turn loop |
| `coordinatorChatStructured` | executes `TRIAGE_SCHEMA` (Gemini round-robin -> Ollama) |

## See

- Objects: [mitm-coordinator](../objects/mitm/mitm-coordinator.md) · [coordinator-client](../objects/mitm/coordinator-client.md) · [workspace-state-permissions](../objects/runtime/workspace-state-permissions.md)
- Source: [src/main/services/agent/mitm-coordinator.ts](../../src/main/services/agent/mitm-coordinator.ts)
