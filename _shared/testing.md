# Testing Gotchas & Verification

Stable testing rules for ABPPAgent. Referenced from [AGENTS.md](../AGENTS.md).

## Test Runner & Scope

- `npm test` runs `vitest run` over `tests/unit/**/*.test.ts` in a **Node** environment (no jsdom, no global setup file).
- Single file: `npx vitest run tests/unit/parser.test.ts`
- Single test: `npx vitest run tests/unit/parser.test.ts -t "<name>"`
- Verification gate before finishing any code change: `npm run typecheck && npm test && npm run docs:check` (add `npm run build` for Vite/Electron/preload/renderer changes).

## Electron & Persistence Gotchas

- Tests import main-process modules directly under Node, where Electron's `app`, `clipboard`, `shell`, and `Notification` are unavailable. Production code must tolerate missing Electron APIs or the test must `vi.mock('electron', ...)` (see `tests/unit/skills-service.test.ts`).
- `getStorageDir()` falls back to `<repo>/.agent-data` (gitignored) when Electron `app` is unavailable, so tests read/write real JSON files on disk.
- `AgentOrchestrator.runLoop` reads back timeline entries through `SessionRepository.getTimeline`. Any test that spies on `saveTimelineItem` must also stub `getTimeline`, or finish-annotation silently no-ops.

## Provider, Skills & Eval Tests

- **Web Chat provider tests** (`web-chat-profiles.test.ts`, `web-chat-scraping.test.ts`, `web-chat-subservices.test.ts`) assert **generated script source strings**. Changing selector scripts in `src/main/services/web-chat/` without updating expectations will fail the suite.
- **`tests/unit/skills-verification.test.ts`** requires a `graphify` skill installed in `~/.claude/skills` or `~/.gemini/config/skills`. Failure on a machine without it is an environment prerequisite, not a code bug.
- **`tests/unit/skills-service.test.ts`** shells out to real `git` (`init`/`commit`) in temporary directories.
- **Agent eval fixtures** live in `tests/fixtures/agent-evals.json`. `npm run eval:agent` runs `scripts/run-agent-evals.mjs`, which replays all 16 fixtures through the real orchestrator via `tests/unit/eval-harness.test.ts` and prints the aggregate report.
- **Live MITM decoder benchmark** lives in `scripts/bench-decoder.ts` (bundled with `esbuild` + `scripts/bench-electron-stub.js` to run against live Gemini round-robin and Ollama models).
