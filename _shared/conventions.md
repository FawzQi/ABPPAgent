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

## IPC 5-File Sync Contract

Renderer talks to main **only** through `window.agentApi` and never imports Electron APIs. Every IPC addition or signature change must update all five files together:

1. `src/shared/ipc-channels.ts` (channel constants)
2. `src/shared/types.ts` (`AgentApi` interface + DTO types)
3. `src/preload/index.ts` (`ipcRenderer.invoke` / event bridge)
4. `src/main/ipc.ts` (`ipcMain.handle` + event broadcasts)
5. `src/preload/index.d.ts` (`window.agentApi` global type)

## Adding or Changing an Agent Tool

Tool definitions live in two primary places plus parser/permission wiring:

1. Model-facing schema: `src/main/services/agent/prompt.ts` (`getAvailableToolsList`)
2. Real dispatch: `src/main/services/agent/orchestrator.ts` (`processToolCall`)
3. Normalization & required args: `src/main/services/agent/parser.ts` (`TOOL_NAME_ALIASES`, `TOOL_PARAMETER_ALLOWLIST`, `TOOL_REQUIRED_PARAMETERS`, `getToolCorrectionExample`)
4. Permission rules: `src/main/services/agent/permissions.ts` (`PermissionGateway.evaluate`)
5. Toggleable settings (if applicable): `src/main/services/tools/custom-tools.ts` and `src/shared/types.ts`

## Code Style & UI

- Default style: 2-space indent, single quotes, **no semicolons** (`src/main/services/agent`, `src/main/services/tools`, `src/shared`, `src/renderer`).
- `src/main/services/web-chat/**` is older code using semicolons and double quotes. Match the file you edit; never reformat an entire file just to normalize style.
- UI is dark-only. Tokens live in `src/renderer/src/styles/globals.css`, while components commonly use literal hex (`#16181d`, `#2c3038`) and Tailwind `slate-*` classes — match the neighbouring component.

## Non-Source & Tooling Paths

- Base prompts are user-overridable at runtime via `custom-prompts.json` (`getAllPrompts()` in `src/main/services/agent/base-prompt.ts`); editing `DEFAULT_*_TEMPLATE` only changes the fallback.
- `.claude/skills/` and `.agents/skills/` are agent tooling that `SkillsService` also discovers at runtime as workspace skills.
- `.agent-data/`, `.abpp/`, `out/`, `graphify-out/` are runtime/build/generated outputs; do not treat them as source or commit unrelated dirty paths.
