---
type: process
status: verified
verified_date: 2026-12-08
verified_commit: 35ae1c8
consumes:
  - ../objects/runtime/orchestrator.md
  - ../objects/runtime/workspace-state-permissions.md
  - ../objects/mitm/mitm-coordinator.md
produces:
  - ../objects/ipc-ui/session-repository.md
  - ../objects/runtime/run-state.md
---

# tool-execution

Validates, authorizes, and executes a decoded batch of local workspace tool calls with fail-fast cancellation and post-mutation file integrity verification.

## Input → Movement → Output

Takes `parsed.toolCalls[]`, `session.workspacePath`, `session.customTools`, and `isPlanMode`. Checks batch safety, runs per-call path/schema validation, repetition and reread guards, `PermissionGateway.evaluate`, and tool dispatch, then verifies mutated files on disk. Produces `ToolResult[]`, updated timeline/modified-file records, and updated file-read SHA state.

## Why this shapeBoedinugroho

Running every call through one sequential, fail-fast pipeline prevents out-of-workspace writes, infinite error loops, redundant full-file rereads, and cascading damage after a failed write or command.

## Steps

1. Reject unsafe batches containing `UNBATCHABLE_TOOLS` (`read_file_full`, `copy_file_to_chat`, `read_full_file`) (`src/main/services/agent/orchestrator.ts:1212-1248`).
2. For each call, run `validateCall(call, workspace)` (`src/main/services/agent/orchestrator.ts:1275`, `src/main/services/agent/workspace-state.ts:67`), repetition guard (exempting read-before-edit errors, `:1305`), and `checkReread` (`:1335`).
3. Evaluate `PermissionGateway.evaluate` and dispatch inside `processToolCall` (`src/main/services/agent/orchestrator.ts:1586-1620`), updating `fileInfo` SHA and `forget` on writes (`:1352-1360`).
4. Fail-fast: if a mutating tool or `run_command` errors inside a batch, cancel remaining calls in the batch (`src/main/services/agent/orchestrator.ts:1372-1383`).
5. Run `checkFileIntegrity` on all successfully written/patched files (`src/main/services/agent/orchestrator.ts:1415-1455`).

## If you change this

- **Hits:** `tests/unit/orchestrator.test.ts`, `tests/unit/workspace-state.test.ts`, `tests/unit/permissions.test.ts`, `tests/unit/filesystem.test.ts`.
- **Does not hit:** `coordinator-client.ts` or Web Chat provider profiles.

## Surfaces

| Surface                                                 | Role                                               |
| :------------------------------------------------------ | :------------------------------------------------- |
| Local filesystem & shell (`src/main/services/tools/**`) | executes reads, writes, patches, git, and commands |
| `SessionRepository`                                     | records tool timeline items and modified files     |

## See

- Objects: [orchestrator](../objects/runtime/orchestrator.md) · [workspace-state-permissions](../objects/runtime/workspace-state-permissions.md) · [mitm-coordinator](../objects/mitm/mitm-coordinator.md)
- Source: [src/main/services/agent/orchestrator.ts](../../src/main/services/agent/orchestrator.ts)
