# ABPPAgent

Standalone Web-Chat powered Electron + TypeScript coding agent with a fast MITM coordinator layer (Gemini Flash-Lite round-robin + `gemini-decision-1` + local Ollama fallback).

Operator agreement: think before coding, surface assumptions, keep changes minimal and surgical, and verify with `npm run typecheck && npm test && npm run docs:check` (plus `npm run build` when touching `electron.vite.config.ts`, Electron entrypoints, preload, or renderer). When adding/renaming/refactoring modules in `src/main/services/` or changing runtime flows, sync the affected `map/` cards and docs (use the `icm-sync` skill).

## Commands

```bash
npm run dev            # electron-vite dev (main + preload + renderer, HMR)
npm run typecheck      # tsc -p tsconfig.node.json && tsc -p tsconfig.json
npm test               # vitest run (tests/unit/**/*.test.ts, node env)
npm run build          # electron-vite build -> out/
npm run eval:agent     # replays 16 eval fixtures via tests/unit/eval-harness.test.ts
npm run docs:check     # verifies links, citations, and map/ card freshness
npm run package:linux  # build + electron-builder -> release/
```

- Single file: `npx vitest run tests/unit/parser.test.ts`
- Single test: `npx vitest run tests/unit/parser.test.ts -t "<name>"`
- No ESLint or Prettier; `typecheck` is the only static gate.

## Routing

| Task | Start here |
| :--- | :--- |
| Understand repo architecture, nouns, processes, or change impact | [map/AGENTS.md](map/AGENTS.md) |
| Check what a change hits before editing | [map/effects/CONTEXT.md](map/effects/CONTEXT.md) |
| Wiring, aliases, IPC 5-file sync, style, repo conventions | [_shared/conventions.md](_shared/conventions.md) |
| Testing gotchas, Electron mocks, `.agent-data`, eval fixtures | [_shared/testing.md](_shared/testing.md) |
| End-to-end MITM pipeline (triage -> Web Chat -> decode -> execute) | [docs/MITM_ARCHITECTURE.md](docs/MITM_ARCHITECTURE.md) |
| Run live decoder benchmark (Gemini round-robin / Ollama) | [scripts/bench-decoder.ts](scripts/bench-decoder.ts) |
| Archived one-off prototypes (do not depend on) | [_archive/](_archive/) |

## Invariant Notes

- Build-pinned source trees (`src/`, `tests/`, `scripts/`) stay at standard Electron/Vite paths; ICM navigation lives alongside them in `_shared/` and `map/`.
- `docs/` holds human/as-built essays; `map/` holds concise, cited edit-graph cards. One home per fact — link instead of copying.
