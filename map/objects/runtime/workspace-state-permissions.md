---
type: object
cluster: runtime
universe: live
status: verified
verified_date: 2026-12-08
verified_commit: 35ae1c8
entity: src/main/services/agent/workspace-state.ts
---

# Workspace State & Permission Gateway

Pre-execution safety layer combining path/arg validation + read tracking (`workspace-state.ts`) and tool approval/Plan-Mode enforcement (`permissions.ts`).

## Why this shape

Every tool call—whether from MITM direct execution, decoded Web Chat prose, or legacy JSON—passes through one workspace boundary check and one permission policy before touching disk or spawning a shell.

## Shape

- `validateCall(call, workspace)` (`src/main/services/agent/workspace-state.ts:67`): strips markdown-link wrappers, rejects out-of-workspace/non-filesystem paths, validates `TOOL_REQUIRED_PARAMETERS` (imported from `parser.ts`), rewrites paths to absolute.
- Read/reread tracking: `recordRead` (`:157`), `hasReadCurrentVersion` (`:164`), `forget` (`:171`), `checkReread` (`:184` -> `'ok' | 'warn' | 'block'`), `fileInfo` (`:139`), `typecheck` (`:198`).
- `PermissionGateway.evaluate` (`src/main/services/agent/permissions.ts:23`): enforces `customTools` toggles, Plan Mode read-only rules, and `autoApprove` vs interactive user approval.

Citations: `src/main/services/agent/workspace-state.ts:67`, `src/main/services/agent/workspace-state.ts:157-198`, `src/main/services/agent/permissions.ts:23`

## Connected to

- **owns:** in-memory per-session file-read SHA cache and permission policy evaluation.
- **owned-by:** [orchestrator.md](orchestrator.md).
- **joins:** `src/main/services/agent/parser.ts` (`TOOL_REQUIRED_PARAMETERS`), `src/main/services/agent/tool-policy.ts`.
- **looks-like-but-is-not:** `isValidDecodedFilePath` in `local-decoder.ts` (pre-filters LLM-extracted strings, does not enforce workspace confinement).

## If you change this

- **Hits:** `tests/unit/workspace-state.test.ts`, `tests/unit/permissions.test.ts`, `orchestrator.ts` batch/tool loop, [processes/tool-execution.md](../../processes/tool-execution.md).
- **Does not hit:** `coordinator-client.ts` or Web Chat provider profiles.

## Surfaces

| Surface | Role |
| :--- | :--- |
| `AgentOrchestrator.runLoop` / `processToolCall` | validates every tool call and records reads |
| `mitm-coordinator` escalation in `orchestrator.ts` | calls `recordRead` for non-truncated `Relevant Files` |

## See

- Source: [src/main/services/agent/workspace-state.ts](../../../src/main/services/agent/workspace-state.ts)
- Source: [src/main/services/agent/permissions.ts](../../../src/main/services/agent/permissions.ts)
