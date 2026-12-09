# ABPPAgent

**AnythingButProPlan Agent** — a desktop coding agent that drives real web-chat LLMs (DeepSeek, Qwen, GLM, ChatGPT, Gemini) through an Electron browser window instead of a paid frontier API key, paired with a fast MITM coordinator layer (Gemini Flash-Lite round-robin + `gemini-decision-1` + local Ollama fallback).

You type a goal in plain language. The agent reads your files, searches the repo, edits code, runs your tests, and stops only when it has verified the work. Everything happens on your machine, inside your workspace, with your existing web-chat login.

```
┌──────────────────────────────────────────────────────────────────┐
│  Composer  →  hidden provider tab  →  tool call  →  result       │
│      ↑                                    ↓                      │
│   Timeline  ←  verification gate  ←  real file/system changes     │
└──────────────────────────────────────────────────────────────────┘
```

---

## Why this exists

Cloud coding agents want metered API keys. Local models want a beefy GPU. ABPPAgent takes a third path: it automates the chat UI you already have open in a browser, then wraps that unreliable transport in a harness strict enough to be trusted with your repository.

| Concern | How ABPPAgent handles it |
|---|---|
| No API keys, no per-token billing | Drives the provider's own web UI via a hidden Electron window |
| Web chat has no function calling | A fast MITM coordinator + gated response decoder (see [docs/MITM_ARCHITECTURE.md](docs/MITM_ARCHITECTURE.md)) with a strict JSON fallback parser |
| Web chat history is not reliable state | Durable `RunState` on disk is the source of truth across turns |
| Models hallucinate "done" | Completion requires an explicit `finish` envelope and passing verification |
| Agents trash files | Read-before-write, atomic writes, git checkpoints, rollback |
| Prompts leak secrets | Credential paths are denied and secret-shaped strings are redacted |

---

## Features

### Transport

- **Five web-chat backends**: DeepSeek, Qwen (chat.qwen.ai), GLM (chat.z.ai), ChatGPT, and Gemini. Pick per session in the sidebar.
- **Hidden-window automation**: typing, sending, stop/continue detection, and response scraping all happen in a dedicated `BrowserWindow` per session, so two sessions can never read each other's replies.
- **Per-target queue**: only one turn touches a given provider at a time (a shared provider page is shared state).
- **Provider health + fallback**: exponential backoff on transport failures, automatic switch to a configured fallback provider, resuming from durable state rather than restarting the conversation. (`Session.fallbackTargets` is stored per session; there is no settings UI for it yet, so set it through the session record.)
- **Intervention banner**: when a provider pauses generation or reports "server busy", you get a desktop notification and an in-app banner with a link to the tab.

### Control loop

- **One autonomous loop** (`AgentOrchestrator.runLoop`) with hard budgets: 80 turns, 200 tool calls, 30 minutes per run.
- **Explicit completion only.** Prose like "all done!" is treated as an unfinished turn. Only `{"tool_call_name":"finish"}` ends a run, and only after the verification gate.
- **Batched tool calls** in one JSON array, with fail-fast semantics: a failed mutation cancels the remaining dependent calls in the batch.
- **Plan mode**: prefix a message with `/plan` for a strictly read-only research pass that produces a step-by-step plan instead of edits.
- **Steering queue**: send a follow-up while the agent is running and it queues behind the current run. The UI always queues; `sendUserMessage(..., { interrupt: true })` aborts the live run first if you want the message to take effect immediately.
- **Retry / rollback**: re-send the last instruction, or restore the workspace to the most recent checkpoint.

### Tool suite (26 tools)

| Category | Tools |
|---|---|
| Shell | `run_command`, `start_process`, `read_process`, `kill_process` |
| Read | `read_file` (line ranges + `Outline` symbol mode), `read_file_full`, `copy_file_to_chat`, `list_directory`, `glob`, `grep_search` |
| Write | `write_file`, `replace_file_content`, `apply_patch`, `multi_edit`, `move_file`, `delete_file` |
| Git | `git_status`, `git_diff`, `git_commit` |
| Planning | `todo_write`, `ask_user`, `check_capabilities` |
| Knowledge | `gitnexus_query`, `gitnexus_context`, `read_skill` |
| Control | `finish` |

`apply_patch` and `multi_edit` are per-file atomic: if any hunk fails to match, nothing is written. `grep_search` supports globs, context lines, and result caps. `read_file` supports `Outline: true` to get a symbol skeleton instead of a full dump.

### Safety guardrails

- **Read before write**: an existing file must have been read in its current form (tracked by sha256) before it can be edited.
- **Atomic writes**: content goes to a temp file and is renamed into place, so a crash cannot leave a half-written file.
- **Truncation guard**: overwriting a substantial file (> 400 bytes) with a suspiciously small payload (< 100 bytes and < 15% of the original) is rejected as likely corruption.
- **Truncated-response refusal**: a mutating call salvaged from a cut-off reply is never executed.
- **Workspace isolation**: every path argument is resolved, checked for `..` escapes and symlink escapes, and rewritten absolute. Non-filesystem values (URLs, markdown links) are rejected.
- **Secret protection**: `.env*`, `*.pem`, `*.key`, `id_rsa`, `.ssh/`, `.aws/`, `.gnupg/`, and similar paths are denied to read tools; secret-shaped assignments in tool output are redacted before they reach the model.
- **Plan mode is genuinely read-only**: mutating tools are disabled and shell commands must match a conservative read-only allowlist.
- **Dangerous command confirmation**: `rm -rf`, `git clean`, `mkfs`, `dd`, `shutdown`, fork bombs, and `git reset --hard` always require approval, even in auto-run mode.
- **Git checkpoints**: before each mutation, a shadow-index tree is written to `refs/abpp/checkpoints/<session>/turn-<n>`, so you can roll back.

### Context and grounding

- **Durable run state** (`run_<sessionId>.json`): task, todos, files read, files modified, commands run, open errors, next step. Injected from turn 2 onward, and used to resume a paused run.
- **Repo grounding**: `AGENTS.md`, `CLAUDE.md`, `.agent/rules.md`, `.agents/rules.md`, and `README.md` are loaded as authoritative conventions, along with an environment snapshot (branch, dirty files, `package.json` scripts, Node version, platform).
- **Relevant file selection**: local BM25 candidate pre-ranking + `gemini-decision-1` relevance scoring (`src/main/services/agent/file-selector.ts`) attaches up to 5 relevant files before escalating to Web Chat.
- **Compaction**: tool results are bounded (24k chars per tool, 80k per turn via water-filling in `src/main/services/agent/budget.ts`, head-and-tail preserved), verbose non-file logs (> 2k chars) are condensed, and ANSI is stripped.
- **Repeat-read guard**: re-reading a file that has not changed since you last read it is warned on first offense and blocked after that.

### UI (the "Cockpit")

- Three columns: sessions/workspace on the left, timeline in the middle, source control and diffs on the right.
- **Timeline cards** collapse tool calls; terminal output streams live; inline diff cards let you approve or reject a mutation.
- **Composer** supports `Enter` to send/queue, `Shift+Enter` for newline, `/` for skill autocomplete, `Tab`/`Enter` to accept a skill, `Esc` to dismiss.
- **Toolbar pills**: `File Selector: ON/OFF`, `Always WebChat: ON/OFF`, `N Skills`, `Retry`, `Rollback`, `Trace`.
- **Trace panel** shows a copyable per-turn log (prompt hash, raw response size, tool calls, durations).
- **Raw provider response** is retained on parse failure inside a collapsible block, so you can see exactly what the model emitted.
- **Settings modal** with six tabs: Custom Tools, Pacing & Delays, Coordinator AI Key, Prompts, Skills, and Coords (coordinate click targets).

### Skills and plugins

- Discovers Claude Code–compatible skills from four tiers: workspace (`.claude/skills`, `.agents/skills`, `.skills`, `skills/`), global (`~/.claude/skills`, `~/.agents/skills`, `~/.gemini/config/skills`), app storage, and plugin caches.
- Invoke a skill explicitly with `/skill-name your request`, or let the agent call `read_skill` on its own.
- Installs skills from a git URL, a local folder, or inline creation, and can open the skills folder for each scope.
- Executes `SessionStart` and `UserPromptSubmit` plugin hooks discovered from workspace and global plugin directories.

### Verification and observability

- **Verification gate**: on `finish`, recent `run_command` results are scanned for a real test/typecheck/lint/build command. A failure blocks completion and reprompts; changed code with no verification command requires an explicit `VerificationJustification`.
- **Self-review**: a bounded `git diff --stat` of touched files is attached to the finish item.
- **JSONL run log** per session: turn index, prompt hash, raw response size, parsed tool calls, result status, durations, errors.
- **Eval harness**: 16 recorded fixtures replayed through the real orchestrator, with thresholds on completion rate, false-finish rate, and safety violations.

---

## Requirements

- Node.js 22.12+ (required by Electron 44 and Vite 7; developed on Node 24)
- A desktop environment (Electron; Linux, macOS, or Windows)
- A free account on at least one supported provider, logged in once inside the provider tab
- Git (optional but strongly recommended — checkpoints, diffs, and self-review use it)
- `gitnexus` CLI (optional — enables the semantic graph tools)

---

## Install and run

```bash
git clone <this-repo> ABPPAgent
cd ABPPAgent
npm install          # runs Electron's postinstall
npm run dev          # electron-vite dev with HMR
```

Production build and packaging:

```bash
npm run build         # compile main + preload + renderer into out/
npm run start         # preview the built app
npm run package:linux # AppImage + deb into release/
```

---

## Quick start

1. **Pick a workspace.** Click the folder icon in the composer and select your project root. The agent can only touch files inside it.
2. **Log in to a provider.** In the left sidebar, pick a provider (DeepSeek, Qwen, GLM, ChatGPT, or Gemini), then click the external-link icon. A window opens; sign in once. The session persists in the `persist:AnythingButProPlan-webchat` partition.
3. **Decide on approvals.** The header toggle switches between **Interactive** (approve shell commands and file edits) and **YOLO (Auto-run)** (auto-approve everything except catastrophic patterns). Start Interactive.
4. **Send a scoped task.** Be explicit about the goal and the verification command:
   ```
   Add a `--json` flag to scripts/report.ts that prints the summary as JSON.
   Verify with `npm run typecheck && npx vitest run tests/unit/report.test.ts`.
   ```
5. **Watch the timeline.** Tool cards collapse; expand one to see arguments and output. Diffs appear inline with approve/reject controls.
6. **Review before you commit.** The right column shows staged/unstaged changes and a full diff viewer. The finish card tells you what verification ran.

---

## How a turn works

```
user goal
   │
   ├─ repo grounding (AGENTS.md, env snapshot) + codebase context
   │
   ▼
prompt  ──►  provider tab  ──►  raw reply
                                   │
                          parse JSON / fenced ```tool block
                                   │
                    ┌──────────────┴──────────────┐
                    │                             │
              tool envelope                   finish envelope
                    │                             │
          validate (args, paths,          verification gate
          workspace, secrets)                │        │
                    │                     failed    passed
             execute tool                   │        │
                    │                  reprompt   mark complete,
          append result to next            (≤3)    write self-review
              prompt, loop
```

Completion is never inferred. If the model writes a paragraph instead of a tool call, the loop detects the format failure, attaches a diagnostic, and reprompts — up to three times before pausing for you.

---

## Best practices

### Prompting the agent

- **State the goal, the constraint, and the check.** "Fix the flaky retry test" is weaker than "Fix `tests/unit/retry.test.ts` flakiness caused by real timers; use fake timers; verify with `npx vitest run tests/unit/retry.test.ts -t retry`."
- **One coherent task per run.** "Refactor auth and also update the docs and bump the version" tends to produce three half-finished threads. Sequence them.
- **Name files when you know them.** The agent can search, but a starting path saves turns.
- **Say what "done" means.** If the repo has no test command, tell the agent what to run, or what manual check is acceptable.
- **Use `/plan` for anything structural.** It forces read-only research and returns a plan with file paths and expected diffs, which you can then execute in a second run.

### Operating the run

- **Start in Interactive mode.** Approve the first few commands to calibrate what the agent does, then switch to YOLO for familiar work.
- **Steer instead of aborting.** Sending a message while a run is active queues it behind the current turn. Abort only when the current direction is actually wrong.
- **Rollback beats fixing forward** when a change went sideways across several files. `Rollback` restores the last checkpoint; then re-state the task with the missing constraint.
- **Read the finish card.** A green finish means a verification command ran and passed. A `not_run` status with a justification means the agent explicitly could not verify — treat that as "review this diff by hand".
- **Use Trace when a run misbehaves.** It shows the prompt hash and the parsed call list per turn, which tells you whether the model or the parser is at fault.

### Repository hygiene

- **Commit or stash before a big run.** Checkpoints are git refs; a clean baseline makes diffs readable and rollback safe.
- **Keep `AGENTS.md` accurate.** It is loaded as authoritative conventions on every run, so it is the cheapest way to teach the agent your build commands, style rules, and off-limits paths.
- **Keep secrets out of reach.** The agent denies `.env` and key files, but do not put credentials in source you expect it to read.
- **Run it inside the project root**, not the home directory. Workspace isolation is the primary safety boundary.

### Tuning

- **If the provider complains about rate limits**, raise *Pacing & Delays* — the cooldown timer starts when a reply is received and blocks the next turn until it elapses.
- **If replies get cut off**, raise the cooldown and the send delay; the transport treats a cut-off reply as `partial` and will not execute mutating calls from it.
- **Disable tools you do not want used.** Turning off File Mutations makes the session read-only in practice. Turning off Terminal Commands prevents shell execution entirely.
- **Leave the repeat-read guard on.** Re-reading unchanged files is the single largest source of wasted turns.
- **Give the agent `gitnexus`** for large repos. BM25 alone is fine for small projects; the symbol graph pays for itself past a few hundred files.

---

## Use-case playbooks

### Bug fix with a regression test

```
/plan the null-deref in src/server/session.ts reported when a request
arrives before the DB pool initializes. Find the exact call path.
```
Review the plan, then run:
```
Implement the fix from the plan. Add a regression test in
tests/unit/session.test.ts. Verify with `npx vitest run tests/unit/session.test.ts`.
```

### Feature build in an unfamiliar repo

```
Read AGENTS.md and the workspace tree. Then add a `--dry-run` flag to the
CLI in src/cli/index.ts that prints planned operations without writing.
Follow existing flag conventions. Verify with `npm run typecheck && npm test`.
```

### Refactor without behavior change

```
Extract the retry logic from src/services/http.ts into src/services/retry.ts
and update all importers. Do not change behavior. Verify with
`npm run typecheck && npx vitest run`.
```
Pair this with **Rollback** if the diff turns out larger than expected.

### Codebase onboarding / review

```
/plan summarize the request lifecycle from IPC entry to provider call,
naming the file and function at each hop.
```
Plan mode never edits, so it is safe to run on a repo you do not own yet.

### Dev server work

```
Start the dev server with `npm run dev` in the background, wait for the
"ready" line, then check `read_process` output for warnings.
```
The agent uses `start_process` for long-lived processes so the loop is never blocked by a server that does not exit.

### Repeating a workflow

Write the steps into a skill (`<workspace>/.claude/skills/release/SKILL.md`), then run `/release patch`. The skill body becomes the agent's directives for that run, which is far more reliable than retyping a long prompt.

---

## Configuration

### Custom tools (per session)

| Toggle | Gates |
|---|---|
| Terminal Commands | `run_command` |
| File Mutations | `write_file`, `replace_file_content`, `apply_patch`, `multi_edit`, `move_file`, `delete_file` |
| Grep Search | `grep_search` |
| Whole-File Read & Copy | `read_file_full`, `copy_file_to_chat` |
| GitNexus Semantic Graph | `gitnexus_query`, `gitnexus_context` |
| Agent Skills Integration | `read_skill` and slash-command expansion |
| Post-write Typecheck | runs `tsc --noEmit` after each edit and appends errors to the tool result |

### Pacing and delays

| Setting | Default | Effect |
|---|---|---|
| Cooldown timer | 3000 ms | Minimum wait after a reply before the next prompt |
| Cooldown jitter | 0–1000 ms | Random addition to the cooldown |
| Send delay | 1000 ms | Wait after typing before clicking send |
| Send jitter | 50–150 ms | Random addition to the send delay |
| Tool delay | 150 ms | Pause between sequential tool executions |

### Prompts

Three templates are editable at runtime and stored in `custom-prompts.json`: the base system prompt, the per-turn suffix (the strict JSON reminder), and the recovery prompt. Editing the defaults in `src/main/services/agent/base-prompt.ts` only changes the fallback — an already-customized prompt wins.

### MITM Coordinator & File Selector

Configure a Google AI Studio API key in the Settings modal (or `GEMINI_API_KEY`) to enable Gemini Flash-Lite round-robin (`gemini-3.5-flash-lite` ↔ `gemini-3.1-flash-lite`) and `gemini-decision-1` file selection / bash classification. When unset or rate-limited, structured coordinator calls fall back automatically to local Ollama (`qwen2.5:3b`). See [docs/MITM_ARCHITECTURE.md](docs/MITM_ARCHITECTURE.md) for the full pipeline and environment variables.

### Storage

Everything lives under `app.getPath('userData')/agent_data` (or `<cwd>/.agent-data` when Electron is unavailable):

```
sessions.json              session list
session-defaults.json      defaults for new sessions
timeline_<sessionId>.json  chat + tool timeline
modified_<sessionId>.json  files changed in this session
run_<sessionId>.json       durable run state
runlog_<sessionId>.jsonl   per-turn trace
custom-prompts.json        edited prompt templates
skills-config.json         skill enable/disable
ai-settings.json           provider keys (OS-encrypted when available)
```

---

## Architecture

```
src/main/index.ts            Electron entrypoint
src/main/ipc.ts              IPC handlers (the only renderer↔main seam)
src/main/services/
  agent/
    orchestrator.ts          the autonomous loop
    parser.ts                protocol parsing, aliases, formatToolResult
    prompt.ts, base-prompt.ts
    context-builder.ts       state block, resume block, tool menu
    run-state.ts             durable state
    verification.ts          finish gate
    self-review.ts           pre-finish diff summary
    provider-health.ts       backoff + fallback selection
    run-log.ts               JSONL observability
    tool-policy.ts           mutating/read-only classification
    workspace-state.ts       call validation, path + secret checks
    sensitive.ts             credential path denial, secret redaction
  tools/
    registry.ts              single source of tool metadata
    filesystem.ts            read/write/patch/glob/outline
    git-tools.ts             status/diff/commit
    process-manager.ts       background processes
    runner.ts                foreground shell with process-group kill
  web-chat/                  window manager, prompt delivery, scraping
  db/                        JSON persistence
src/preload/index.ts         window.agentApi bridge
src/renderer/src/            React 19 + Tailwind cockpit
```

**Adding a tool** touches three places: the registry (metadata), an orchestrator dispatch branch (behavior), and — only if it needs new parameter aliases — the parser allowlist. Required parameters, path validation, mutating classification, and the prompt menu all derive from the registry, and a unit test enforces that.

---

## Development

```bash
npm run dev        # run the app with HMR
npm run typecheck  # tsc over main/preload/shared and renderer/shared
npm test           # vitest, tests/unit/**/*.test.ts
npm run build      # electron-vite build
npm run eval:agent # replay 16 fixtures via tests/unit/eval-harness.test.ts
npm run docs:check # verify links, citations, and map/ freshness
```

Single file / single test:

```bash
npx vitest run tests/unit/parser.test.ts
npx vitest run tests/unit/parser.test.ts -t "normalizes capability aliases"
```

Current gate: **41 test files, 337 tests**, plus 16 evaluation fixtures reporting 87.5% completion, 0% false finishes, 0% safety violations.

---

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| "Agent paused: failed to reply in tools JSON format" | The model ignored the protocol three times. Open the raw-response block on the warning card, then retry with a shorter instruction or switch providers. |
| "Server busy" / generation paused | Provider-side rate limiting. Raise the cooldown, or switch target in the sidebar. The intervention banner links to the tab. |
| "Login Required" / "not signed in" | The provider window lost its session. The agent pauses instead of retrying. Click the banner's open button (it focuses the session's own provider window), sign in, then send a follow-up to resume. |
| Provider replies are cut off mid-JSON | The reply was truncated. Mutating calls from truncated replies are refused by design. Raise the send delay and cooldown, then retry. |
| "outside the workspace" | A path argument escaped the workspace root (directly or via symlink). The agent only operates inside the selected folder. |
| "sensitive_path" | A read targeted a credential file (`.env`, `*.pem`, `.ssh/`, …). This denial is intentional and not configurable per call. |
| "has not been read in its current form" | Write-before-read gate. The agent must read the file (or pass `Overwrite: true` for a deliberate full replacement). |
| "file already exists and its current version has not been read" | Same gate for `write_file`. Prefer `replace_file_content` or `apply_patch` for edits. |
| Overwrite rejected with a byte count | The truncation guard fired. Re-send the complete file, or use `apply_patch`. |
| Tests fail with a `graphify` skill check | A test requires a machine-installed skill (`~/.claude/skills` or `~/.gemini/config/skills`). Environment prerequisite, not a code bug. |
| Run stops at 80 turns / 200 calls / 30 minutes | Hard budget. Review the timeline and send a follow-up; durable state resumes the task. |
| Diff viewer shows nothing | The workspace is not a git repository, or the file is gitignored. Checkpoints, diffs, and self-review require git. |

---

## Limitations

- **DOM automation is fragile by nature.** A provider redesign breaks selectors. Profiles live in `src/main/services/web-chat/profiles/` and are covered by tests that assert generated script source, so changes are detectable but still require maintenance.
- **Providers change their terms.** Use your own account, respect rate limits, and keep the pacing conservative.
- **No native function calling.** Every turn pays the cost of a strict-JSON instruction and a parser. The recovery loop is good, not free.
- **Windows process handling is less precise.** On Unix the runner kills the whole process group; on Windows it kills the direct child.
- **Background processes are global.** They are not scoped to a session and survive until killed or the app exits.
- **The orchestrator is still one large module.** Tool dispatch, the loop, and finish handling share a file. Registry and budget extraction are done; further decomposition is planned.

---

## License

No license file is present in this repository. Treat it as private unless the owner adds one.
