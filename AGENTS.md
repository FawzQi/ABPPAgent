# AGENTS.md

Operator working agreement: think before coding, surface assumptions instead of guessing, keep
changes minimal and surgical, and define a verifiable success check before implementing.
Prefer asking over inventing repo conventions.

## Commands

```bash
npm run dev            # electron-vite dev (main + preload + renderer, HMR)
npm run typecheck      # tsc -p tsconfig.node.json && tsc -p tsconfig.json  (both must pass)
npm test               # vitest run; only tests/unit/**/*.test.ts, node environment
npm run build          # electron-vite build -> out/
npm run eval:agent     # prints fixture summary only (see Testing)
npm run package:linux  # build + electron-builder (writes release/)
```

- Single file: `npx vitest run tests/unit/parser.test.ts`
- Single test: `npx vitest run tests/unit/parser.test.ts -t "normalizes capability aliases"`
- There is **no** ESLint, Prettier, or lint script. Do not add or invoke one; `typecheck` is the only static gate.
- Verify before finishing: `npm run typecheck && npm test`. Add `npm run build` when touching
  `electron.vite.config.ts`, an Electron entrypoint, preload, or renderer.

## Layout and wiring

- Three Electron entrypoints, each build input fixed in `electron.vite.config.ts`:
  `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/index.html` → `src/renderer/src/main.tsx`.
  A new entrypoint requires editing that config.
- Aliases: `@shared` → `src/shared` in all targets, both tsconfigs, and `vitest.config.ts`.
  `@` → `src/renderer/src` exists **only** for the renderer (`tsconfig.json`). Do not use `@/` in
  `src/main`, `src/preload`, or `src/shared`.
- Two tsconfigs split by process: `tsconfig.node.json` (`src/main`, `src/preload`, `src/shared`,
  `tests/unit`, config files) and `tsconfig.json` (`src/renderer`, `src/shared`, preload d.ts).
  `strict` and `verbatimModuleSyntax` are on, so type-only imports need `import type`.
- IPC is defined in five places that must stay in sync: `src/shared/ipc-channels.ts` (constants),
  `src/shared/types.ts` (`AgentApi`), `src/preload/index.ts` (invoke bridge),
  `src/main/ipc.ts` (`ipcMain.handle` + event broadcast), `src/preload/index.d.ts` (`window.agentApi`).
- Persistence is JSON files, not a DB: `SessionRepository` writes atomic temp-file renames under
  `getStorageDir()` = `app.getPath('userData')/agent_data`, or `<cwd>/.agent-data` when Electron
  `app` is unavailable (tests). Files: `sessions.json`, `session-defaults.json`,
  `timeline_<sessionId>.json`, `modified_<sessionId>.json`, plus `custom-prompts.json` and
  `skills-config.json`.
- Renderer talks to main only through `window.agentApi`; it never imports Electron APIs.

## Agent runtime contracts

- `AgentOrchestrator.runLoop` (`src/main/services/agent/orchestrator.ts`) is the only autonomous
  loop. Completion is **only** the explicit `finish` envelope; prose "done" claims are treated as
  an unfulfilled turn and trigger recovery. Do not reintroduce prose completion bypass.
- Run budgets are exported and enforced: `MAX_AGENT_TURNS=80`, `MAX_AGENT_TOOL_CALLS=200`,
  `MAX_AGENT_RUN_MS=30min`, plus `MAX_TOOL_RESULT_CHARS` / `MAX_TURN_RESULTS_CHARS` bounds on tool
  output fed back to the model.
- Tool definitions live in two separate places that must both change together: the model-facing
  schema in `prompt.ts#getAvailableToolsList`, and the real dispatch in
  `orchestrator.processToolCall`. Adding a tool also touches `parser.ts` (`TOOL_NAME_ALIASES`,
  `TOOL_PARAMETER_ALLOWLIST`, `TOOL_REQUIRED_PARAMETERS`, `getToolCorrectionExample`),
  `permissions.ts#evaluate`, and `custom-tools.ts` / `shared/types.ts` if it is toggleable.
- Required tool args are single-sourced in `parser.ts#TOOL_REQUIRED_PARAMETERS`;
  `workspace-state.ts#validateCall` imports them. If any recognized call in a batch fails
  validation, the orchestrator rejects the whole batch and executes nothing.
- The only batching restriction the orchestrator enforces is `UNBATCHABLE_TOOLS`
  (`read_file_full`, `copy_file_to_chat`, `read_full_file`). `run_command` and file mutations
  *are* batchable today (there is a test asserting that).
- `validateCall` strips markdown-link path wrappers, rejects non-filesystem and out-of-workspace
  paths, and rewrites path args to absolute. It runs before every filesystem access.
- On `finish`, `inspectVerificationEvidence` inspects recent `run_command` results for
  test/typecheck/lint/build commands; a failure blocks completion and reprompts (bounded).
  The resulting `verification` status is attached to the finish timeline item.
- Web chat providers are DOM automation, no API keys. Per-provider selectors/scripts live in
  `src/main/services/web-chat/profiles/*.ts`; hidden windows use partition
  `persist:AnythingButProPlan-webchat`.
- `prompt-delivery` emits `diagnostic: 'partial' | 'empty' | 'transport'` (the shared
  `WebChatSendResult` type also allows `'stale'`, currently unused). The orchestrator must not
  parse an incomplete response as an actionable turn; keep that gate.
- Base prompts are user-overridable at runtime via `custom-prompts.json`
  (`getAllPrompts()`), so editing a `DEFAULT_*_TEMPLATE` in `base-prompt.ts` only changes the
  fallback, not an already-customized prompt.

## Testing gotchas

- Only `tests/unit/**/*.test.ts` run; there is no jsdom setup and no global setup file.
  Browser-provider logic is tested by asserting **generated script source strings**, so changing
  a selector script without updating its test expectation fails the suite.
- Tests import main-process modules directly under Node. Electron's `app`, `clipboard`,
  `shell`, `Notification` are unavailable there, so code must tolerate that or the test must
  `vi.mock('electron', ...)` (see `tests/unit/skills-service.test.ts`).
- `getStorageDir()` falls back to `<repo>/.agent-data` during tests, so tests read/write real
  files (gitignored). Some tests spy on `SessionRepository`; `runLoop` reads back through
  `getTimeline`, so a mocked `saveTimelineItem` must also stub `getTimeline` or finish
  annotation silently no-ops.
- `tests/unit/skills-verification.test.ts` requires a `graphify` skill installed in a machine
  skill dir (`~/.claude/skills` or `~/.gemini/config/skills`). It fails on machines without it —
  an environment prerequisite, not a code bug.
- `tests/unit/skills-service.test.ts` shells out to real `git` (init/commit) in temp dirs.
- Recorded agent fixtures live in `tests/fixtures/agent-evals.json`
  (`id`, `input`, `responses[]`, `expected.executedTools`, `expected.finishRequired`).
  `npm run eval:agent` only prints metadata; actual replay happens in
  `tests/unit/orchestrator.test.ts` through the injectable `ModelTurn` seam.

## Conventions

- Default style: 2-space indent, single quotes, **no semicolons**
  (`src/main/services/agent`, `src/main/services/tools`, `src/shared`, `src/renderer`).
- `src/main/services/web-chat/**` is older code using semicolons and double quotes. Match the file
  you are editing; never reformat a whole file to "fix" style.
- UI is dark-only. Tokens live in `src/renderer/src/styles/globals.css` and `docs/DESIGN.md`, but
  components commonly use literal hex (`#16181d`, `#2c3038`) and Tailwind `slate-*` classes —
  follow the neighbouring component.
- `docs/SYSTEM_DOCUMENTATION.md` is partly stale (e.g. it still describes a prose "completion
  bypass" and omits run budgets). Trust code and tests over prose.
- `graphify-out/` is a large generated knowledge graph artifact (~11 MB), not source; treat it as
  build output. `.agents/rules/graphify.md` asks agents to query it for architecture questions.
- `.claude/skills/` and `.agents/skills/` are agent tooling, but `SkillsService` also discovers
  them at runtime as workspace skills — editing one changes both your tooling and the app's
  prompt catalog. `.claude/` is gitignored; `.agents/skills/impeccable/` is currently staged.

## Repo state

- `AGENTS.md` and `CLAUDE.md` are gitignored.
- The worktree routinely carries substantial uncommitted/staged changes (agent skills, graphify
  output). Do not revert, clean, or stage unrelated paths; scope edits to the task.
