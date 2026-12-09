# Repo Conventions & Wiring

Stable factory rules for editing ABPPAgent. Referenced from [AGENTS.md](../AGENTS.md).

## Electron Entrypoints & Build Wiring

- Three fixed build inputs in [electron.vite.config.ts](../electron.vite.config.ts):
  - `src/main/index.ts`
  - `src/preload/index.ts`
  - `src/renderer/index.html` -> `src/renderer/src/main.tsx`
- Adding a new entrypoint requires updating `electron.vite.config.ts`.
- Aliases:
  - `@shared` -> `src/shared` in all targets, both tsconfigs, and `vitest.config.ts`.
  - `@` -> `src/renderer/src` exists **only** in the renderer (`tsconfig.json`). Never use `@/` in `src/main`, `src/preload`, or `src/shared`.
- Two tsconfigs split by process:
  - `tsconfig.node.json`: `src/main`, `src/preload`, `src/shared`, `tests/unit`, config files.
  - `tsconfig.json`: `src/renderer`, `src/shared`, preload `.d.ts`.
  - `strict` and `verbatimModuleSyntax` are enabled; type-only imports must use `import type`.

## IPC Sync Contract

Renderer talks to main **only** through `window.agentApi` and never imports Electron APIs. Every IPC addition or signature change must update these four files together (`src/preload/index.d.ts` re-exports `AgentApi` automatically):

1. `src/shared/ipc-channels.ts` (channel constants)
2. `src/shared/types.ts` (`AgentApi` interface + DTO types)
3. `src/preload/index.ts` (`ipcRenderer.invoke` / event bridge)
4. `src/main/ipc.ts` (`ipcMain.handle` + event broadcasts)
5. `src/preload/index.d.ts` (global `window.agentApi` binding — only touch if adding a new global)

## Adding or Changing an Agent Tool

`src/main/services/tools/registry.ts` (`TOOL_REGISTRY`) is the **single source of truth** for tool metadata; the prompt menu (`prompt.ts#renderToolMenu`), parser required-parameter table, workspace path validation, and mutating classification all derive from it. Adding or changing a tool touches:

1. Metadata & schema: `src/main/services/tools/registry.ts` (`TOOL_REGISTRY`)
2. Real dispatch: `src/main/services/agent/orchestrator.ts` (`processToolCall`)
3. Parameter/name aliases (only if needed): `src/main/services/agent/parser.ts` (`TOOL_NAME_ALIASES`, `TOOL_PARAMETER_ALLOWLIST`, `getToolCorrectionExample`)
4. Permission / toggle rules (if gated): `src/main/services/agent/permissions.ts` (`PermissionGateway.evaluate`), `src/main/services/tools/custom-tools.ts`, and `src/shared/types.ts`

## Code Style & UI

- Default style: 2-space indent, single quotes, **no semicolons** (`src/main/services/agent`, `src/main/services/tools`, `src/shared`, `src/renderer`).
- `src/main/services/web-chat/**` is older code using semicolons and double quotes. Match the file you edit; never reformat an entire file just to normalize style.
- UI is dark-only. Tokens live in `src/renderer/src/styles/globals.css`, while components commonly use literal hex (`#16181d`, `#2c3038`) and Tailwind `slate-*` classes — match the neighbouring component.

## Non-Source & Tooling Paths

- Base prompts are user-overridable at runtime via `custom-prompts.json` (`getAllPrompts()` in `src/main/services/agent/base-prompt.ts`); editing `DEFAULT_*_TEMPLATE` only changes the fallback.
- `.claude/skills/` and `.agents/skills/` are agent tooling that `SkillsService` also discovers at runtime as workspace skills.
- `.agent-data/`, `.abpp/`, `out/`, `graphify-out/` are runtime/build/generated outputs; do not treat them as source or commit unrelated dirty paths.
