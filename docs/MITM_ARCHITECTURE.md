# ABPPAgent MITM (Man-in-the-Middle) Architecture

This document explains how ABPPAgent's **MITM (Man-in-the-Middle)** runtime works end-to-end: from receiving a user task, deciding whether to handle it locally or escalate to a Web Chat LLM, asking the Web Chat LLM how to solve it, decoding the natural-language reply into executable local tool calls, executing those tools safely on the workspace, and looping until verified completion.

---

## 1. Why MITM?

ABPPAgent drives consumer **Web Chat LLMs** (DeepSeek, Qwen, GLM, ChatGPT, Gemini) via Electron DOM automation—requiring **no paid frontier API keys**. However, Web Chat LLMs are unreliable when forced to emit strict JSON tool envelopes every turn and cannot directly read or edit local files.

The **MITM Coordinator Layer** solves this by sitting between the user, the local workspace, and the Web Chat LLM:

| Role | Component | Responsibility |
| :--- | :--- | :--- |
| **Heavy Reasoner** | Web Chat LLM (browser DOM) | Architecture, multi-file coding, debugging, refactoring—responds in natural prose + Markdown code/patch/bash blocks. |
| **Fast Coordinator (MITM)** | Gemini Flash-Lite (round-robin) → Local Ollama fallback | Triage routing, file-path/bash decoding, large log summarization, and post-execution finish/follow-up decisions using structured JSON schemas. |
| **Deterministic Executor** | `AgentOrchestrator` + Local Tools | Path validation, permissions, file reads/writes/patches, shell commands, syntax/integrity checks, and run budgets. |

---

## 2. End-to-End Flow

```mermaid
flowchart TD
    U["User Task (handleUserMessage)"] --> S0["Stage 0: Session Lock, /plan or Skill Expansion,\nProject Tree + RunState"]
    S0 --> T["Stage 1: MITM Triage (triageUserTask)"]

    T -->|route: refuse| REF["Finish with Refusal Message"]
    T -->|route: local_direct| LD["Execute Local Direct Calls\n+ File Integrity Check"]
    LD -->|All OK| FIN1["Finish Immediately\n(0 Web Chat Turns)"]
    LD -->|Error / Integrity Issue| ESC_ERR["Assemble Escalation Prompt\n+ Error Report"]

    T -->|route: escalate_webchat| S2["Stage 2: Run Read-Only Dependency Checks\n+ BM25 / gemini-decision-1 File Selector (up to 5 files)\n+ Append SIMPLE_OUTPUT_FORMAT_HINT"]

    ESC_ERR --> WC
    S2 --> WC["Stage 3: Send Prompt to Web Chat\n(sendToWebChat DOM Automation)"]

    WC -->|Intervention / Captcha / Sign-in| PAUSE["Pause Run & Notify User"]
    WC -->|Diagnostic Error| FB["Provider Fallback or Retry (<= 3)"]
    FB --> WC
    WC -->|Complete Response| DEC["Stage 4: Decode Response (decodeWithLocalLlm)\n1. Extract [BLOCK_n] Skeleton\n2. Explicit Finish / Deterministic Fast-Path (0ms)\n3. Gated Narrow Decoders (Gates 1-4)\n4. Partial-Overwrite -> Patch Upgrade"]

    DEC -->|finished: true / no actions| FIN2["Verification + Self-Review -> Finish"]
    DEC -->|toolCalls[]| EXEC["Stage 5: Validate, Guard & Execute Tools\n(validateCall, Repetition/Reread Guards,\nPermissions, Fail-Fast Batch)"]

    EXEC --> INT["Stage 6: Post-Mutation File Integrity Gate\n(JSON / HTML / Python / JS syntax)"]
    INT -->|Broken File| ERR_PROMPT["buildErrorFollowUpPrompt"]
    ERR_PROMPT --> WC

    INT -->|OK| FU["Stage 7: Budget Tool Results & Decide Next Step\n(prepareNaturalToolResults + decideFollowUpWithLocalLlm)"]
    FU -->|decision: finish| FIN2
    FU -->|decision: follow_up| REDACT["Redact Secrets & Strip ANSI"]
    REDACT --> WC
```

---

## 3. Coordinator LLM Backend (Cloud Round-Robin + Local Fallback)

All structured MITM decisions (triage, decoding gates, non-file output summarization, follow-up decision) go through `coordinatorChatStructured` in [coordinator-client.ts](../src/main/services/local-llm/coordinator-client.ts). Fast binary/scoring decisions (file-relevance ranking and ambiguous bash-block classification) can additionally use `callGeminiDecision` (`gemini-decision-1` via `/v1beta/decisions`) in [decision-client.ts](../src/main/services/local-llm/decision-client.ts).

### Backend Resolution (`backend: 'auto' | 'gemini' | 'ollama'`)
1. Default backend is `'auto'` (overridable via `ABPP_COORDINATOR_BACKEND` or `ABPP_DECODER_BACKEND`).
2. When `backend !== 'ollama'` and a Google API key is available (`config.geminiApiKey`, `GEMINI_API_KEY`, or stored app settings):
   - **Round-Robin Pool**: `GEMINI_ROUND_ROBIN_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']`.
   - Each call alternates starting model via `resolveGeminiCandidateOrder`, spreading traffic across two independent rate-limit buckets.
   - Calls Gemini `:generateContent` with `temperature: 0`, `responseMimeType: 'application/json'`, and `responseSchema` converted via `toGeminiSchema`.
   - On retryable errors (`429`, `503`, `500`, `404`, timeout/quota), it retries the other Gemini model in the pool.
3. **Direct Local Fallback**: If all Gemini candidates fail (or no API key is configured, or `backend === 'ollama'`), it falls back **directly to local Ollama** (`chatStructured` in [ollama-client.ts](../src/main/services/local-llm/ollama-client.ts)) using `DEFAULT_OLLAMA_MODEL = 'qwen2.5:3b'` with JSON-schema grammar enforcement.

---

## 4. Stage 0: Receiving the Task & Preparing Context

Entry point: `AgentOrchestrator.handleUserMessage` in [orchestrator.ts](../src/main/services/agent/orchestrator.ts).

1. **Session Concurrency**: Acquires a per-session `KeyedLock`. If a run is already active, the incoming message is queued in FIFO order (`pendingMessages`)—or interrupts the current run first if `options.interrupt` is set.
2. **Mode & Skill Expansion**:
   - `/plan ...` activates read-only Plan Mode instructions.
   - Slash commands matching enabled skills (`SkillsService.matchSlashCommand`) inject the skill's directives into `effectiveUserText`.
3. **Workspace Grounding**:
   - `buildWorkspaceTree` ([repo-instructions.ts](../src/main/services/agent/repo-instructions.ts)) builds a clean folder tree: ignores noise directories (`.git`, `node_modules`, `.gitnexus`, `.archify`, `.claude`, `.agents`, `.wrangler`, etc.), sorts non-dot directories before dot-directories, and lists root-level files first so important config/docs are never crowded out.
4. **Durable RunState**: If an earlier run was paused with incomplete progress, `buildResumeBlock` prepends the previous state before calling `initRunState` and entering `runLoop`.

---

## 5. Stage 1: MITM Triage

Before touching Web Chat, `runLoop` calls `triageUserTask` ([mitm-coordinator.ts](../src/main/services/agent/mitm-coordinator.ts)) — unless the user enabled **Always WebChat** (`alwaysAskWebChat`), which bypasses local triage and goes straight to Stage 2 file selection and Web Chat escalation.

### What Triage Sees
- `Workspace` path and `OS` platform (`process.platform`)
- `formatCapabilitiesContext(customTools)` — which tools are enabled or disabled by user settings
- `Project Tree`
- `User Request` skeleton (any fenced code blocks pasted by the user are extracted into `[BLOCK_n]` placeholders via `extractResponseBlocks` so the coordinator never has to re-emit raw code)

### Three Possible Routes

| Route | When Chosen | What Happens Next |
| :--- | :--- | :--- |
| **`refuse`** | Task requires a disabled capability, accesses outside the workspace, logs into external accounts/payments, or controls unattached hardware. | Immediately finishes the run with `refusalMessage` in the user's language. |
| **`local_direct`** | Light, self-contained task: answering a simple question (`directAnswer`), saving code the user already pasted (`block_id`), creating a tiny file (≤ 30 lines), deleting/reading/searching a file, or running a single explicit CLI command. | Materializes calls via `materializeDirectCalls` (up to 6 actions), runs `upgradePartialOverwritesToPatches` on writes, executes locally with `validateCall` + `processToolCall`, and runs `checkFileIntegrity`. If all succeed → **finishes immediately (0 Web Chat turns)**. If any tool fails or integrity check fails → **auto-escalates to Web Chat** with `buildErrorFollowUpPrompt`. |
| **`escalate_webchat`** | Heavy coding: designing apps, writing non-trivial code, multi-file edits, debugging, refactoring (also the safe fallback if triage fails). | Returns up to **5 `neededFiles`** from the Project Tree and up to **3 `dependencyChecks`** (whitelisted safe read-only commands like `node -v`, `python3 --version`, `git --version`). |

---

## 6. Stage 2: Context Assembly & Escalation Prompt

When escalating to Web Chat (`orchestrator.ts` → `mitm-coordinator.ts`):

1. **Read-Only Dependency Checks (`runReadOnlyDependencyChecks`)**:
   - Each command is validated against `SAFE_READONLY_DEP_RE` (no shell metacharacters `[;&|`$><\r\n]`, max 80 chars, only version/existence checks).
   - Executed via `execFileSync` (4 s timeout, no shell interpolation); first 3 lines of output are captured.
2. **Relevant File Selection & Pre-Registering Read Files**:
   - When the automatic **File Selector** toggle is enabled, `selectRelevantFilesWithDecision` ([file-selector.ts](../src/main/services/agent/file-selector.ts)) pre-ranks workspace files via BM25 and scores top candidates with `gemini-decision-1` ([decision-client.ts](../src/main/services/local-llm/decision-client.ts)), merging up to 5 relevant files with triage's `neededFiles`.
   - Any attached file that exists and is ≤ 6,000 bytes is automatically registered via `recordRead(session.id, abs)` so that if Web Chat immediately proposes a `replace_file_content` patch on Turn 1, the read-before-edit guard passes without wasting a turn.
3. **Prompt Assembly (`assembleEscalationPrompt`)**:
   - Combines:
     - `Workspace: <root>` + `Project Tree`
     - `System Environment:` (dependency check outputs, if any)
     - `Relevant Files:` (each file capped at `MAX_CONTEXT_FILE_CHARS = 6,000`, total capped at `MAX_TOTAL_CONTEXT_CHARS = 18,000`)
     - `SIMPLE_OUTPUT_FORMAT_HINT` ([base-prompt.ts](../src/main/services/agent/base-prompt.ts)) — lightweight, natural-language hints (`File: <path>`, `<<<<<<< SEARCH / ======= / >>>>>>> REPLACE`, `Run:`, `## Usage` for non-executable examples, 4-backtick outer fence for `.md` files)
     - The user's original task.

---

## 7. Stage 3: Asking the Web Chat LLM

Inside `while ((currentPrompt || pendingInitialResponse) && !signal.aborted)`:

1. **Run Budgets**: Checks `MAX_AGENT_RUN_MS` (30 min), `MAX_AGENT_TURNS` (80), and `MAX_AGENT_TOOL_CALLS` (200) from [budget.ts](../src/main/services/agent/budget.ts).
2. **Cooldown Pacing**: Waits until `cooldownExpiresAt` (`cooldownTimerMs` + random jitter) before sending.
3. **DOM Delivery (`sendToWebChat`)**:
   - Managed by [web-chat-service.ts](../src/main/services/web-chat/web-chat-service.ts), [prompt-delivery.ts](../src/main/services/web-chat/prompt-delivery.ts), and provider profiles in `src/main/services/web-chat/profiles/*.ts` (hidden `BrowserWindow` using partition `persist:AnythingButProPlan-webchat`).
   - Types/pastes the prompt, clicks Send, monitors generation completion, and scrapes the final response.
4. **Error & Intervention Handling**:
   - **Human Intervention** (`needsIntervention`: login required, CAPTCHA, busy server) → immediately pauses the session so the operator can intervene.
   - **Incomplete / Transport Diagnostics** (`partial`, `empty`, `transport`) → **never** passed to the decoder. Records provider failure, tries `pickFallbackTarget` (switching to a healthy fallback Web Chat provider and resuming from `buildResumeBlock`), or retries up to 3 times.

---

## 8. Stage 4: Decoding the Web Chat Response

The raw Markdown response from Web Chat is passed to `decodeWithLocalLlm` in [local-decoder.ts](../src/main/services/agent/local-decoder.ts).

### 8.1 Block Extraction (`extractResponseBlocks`)
1. Strips `<thought>...</thought>` and `<think>...</think>` blocks.
2. Parses all fenced code blocks (supporting 3+ backticks or tildes, so 4-backtick `.md` files preserve nested 3-backtick blocks) and DOM-scraped language labels above fences.
3. Classifies each block into one of three types and replaces its body in the prose with a compact `[BLOCK_n (...)]` token:
   - **`patch`**: contains `<<<<<<< SEARCH / ======= / >>>>>>> REPLACE` hunks OR unified diff hunks (`parseUnifiedDiffHunks` for `diff`/`patch` fences, extracting target path from `+++ b/...`).
   - **`code`**: source files, including shebang scripts (`#!/usr/bin/env ...`, `#!/bin/...`).
   - **`bash`**: shell commands (by language tag or shell-snippet heuristic).

> **Key Advantage**: The coordinator LLM only ever reads the compact prose **skeleton** with `[BLOCK_n]` IDs—never regenerating source code. Full file contents and patch hunks are hydrated deterministically in TypeScript, eliminating transcription bugs and saving tokens.

### 8.2 Zero-Latency Deterministic Fast-Paths (0 ms, 0 LLM Calls)
1. **Explicit Finish (`isExplicitFinishReply`)**: If the reply contains `STATUS: DONE` or a completion phrase with no patch/file directives and no executable bash blocks → returns `finished: true`.
2. **Pure Deterministic Extraction**: If the reply already uses explicit `File: <path>` directives, fence metadata file paths, or `Run:` directives (and has no ambiguous prose side read/delete signals) → extracts `write_file` / `replace_file_content` / `apply_patch` / `run_command` directly in 0 ms.

### 8.3 Gated Narrow Decoders (`decodeWithGatedNarrowDecoders`)
When the Web Chat reply is free-form prose without strict directives, ABPPAgent runs **narrow, single-responsibility structured decoders** in parallel instead of one monolithic prompt:

- **Deterministic Pre-Filters (0 ms)**:
  - `isNonFileDiagramBlock`: skips `text`/`txt`/`ascii` blocks without a `File:` header that look like directory trees or ASCII diagrams (`├──`, `└──`, `│ `, `─►`, `dir/`).
  - `classifyBashBlockDirectives`: bash blocks immediately under a standalone `Run:` execute deterministically; bash blocks under documentation headings (`## Usage`, `## Cara pakai`, etc.), containing placeholders (`<YOUR_API_KEY>`, `/path/to/...`), or launching interactive GUIs are skipped deterministically.
  - Inline `Run: <cmd>` lines are extracted deterministically.
- **Branch 1 — Response has fenced blocks** (Gates 1–3 run in parallel via `Promise.all`):
  - **Gate 1 — File-Path Mapper**: Maps each `code`/`patch` `BLOCK_ID` to its target file path (or `""` if illustrative only). Validated by `isValidDecodedFilePath` (rejects trailing `/`, bare language names like `javascript`, directory paths, and non-file tokens like `R@k` or `MRR` unless in `EXTENSIONLESS_FILENAMES` like `Dockerfile`/`Makefile`). If any path is invalid, runs **1× conditional repair**.
  - **Gate 2 — Pure Binary Bash Classifier**: Runs only on remaining ambiguous bash blocks, classifying each strictly as `execute_now` or `ignore_usage` (tries `callGeminiDecision` first when available, falling back to `coordinatorChatStructured`).
  - **Gate 3 — Side-Action Extractor**: Triggered **only** when prose contains read/delete verbs + path-like tokens alongside code blocks; extracts extra `read_paths` / `delete_paths`.
- **Branch 2 — Response has NO fenced blocks**:
  - **Gate 4 — No-Block Intent Router**: Classifies prose into `run_commands` (verified verbatim against `rawResponse`), `read_files`, `delete_files`, `ask_user`, or `finish`.

### 8.4 Partial-Overwrite Protection (`upgradePartialOverwritesToPatches`)
Before returning decoded `write_file` calls, ABPPAgent checks whether the target file already exists and is substantially larger than the proposed block (or prose indicates a partial edit like *"replace the X section"*). If so, it prevents an accidental full-file wipe by upgrading the partial snippet into targeted `replace_file_content` / `apply_patch` hunks.

---

## 9. Stage 5: Validation, Safety Gates & Local Tool Execution

Back in `AgentOrchestrator.runLoop` ([orchestrator.ts](../src/main/services/agent/orchestrator.ts)):

1. **Truncated Mutation Guard**: Fails closed if a truncated response contains any mutating tool (`isMutatingTool`).
2. **Batch Safety**: Rejects batches that mix `UNBATCHABLE_TOOLS` (`read_file_full`, `copy_file_to_chat`, `read_full_file`) with other tools.
3. **Per-Call Gates** (executed sequentially with `toolExecutionDelayMs`, default 150 ms):
   - **`validateCall`** ([workspace-state.ts](../src/main/services/agent/workspace-state.ts)): Strips markdown-link wrappers, rejects out-of-workspace/non-filesystem paths, enforces required arguments (`TOOL_REQUIRED_PARAMETERS`), and normalizes paths to absolute.
   - **Repetition Guard**: Blocks repeating the exact same failed/empty call from the last 20 calls—with an explicit exemption for read-before-edit prerequisite errors so retrying `replace_file_content` after `read_file` succeeds.
   - **Reread Guard (`checkReread`)**: Warns on the first redundant full reread of an unchanged file and blocks subsequent ones.
   - **Permission Gateway (`PermissionGateway.evaluate`)**: Enforces `customTools` toggles, Plan Mode read-only rules, and `autoApprove` vs interactive user approval.
   - **Execution (`processToolCall`)**:
     - Computes diff previews for file edits.
     - Executes filesystem tools (`writeFile` rejects directory targets; `writeAtomic` cleans up orphan `.tmp` files on rename failure), git tools, search tools, or shell commands (`ProcessRunner`—single-file `cat` commands also auto-register `recordRead`).
     - Appends `[sha256=... bytes=...]` metadata to successful reads/writes and invalidates cached read state (`forget`) on writes.
   - **Fail-Fast Batch Cancellation**: If a mutating tool or `run_command` fails inside a multi-tool batch, remaining calls in that batch are immediately canceled (`Skipped: Canceled because preceding action ... failed.`).
4. **Optional Post-Write Typecheck**: If `enablePostWriteCheck` is enabled and a file was written, appends workspace `typecheck` output to the last tool result.

---

## 10. Stage 6: Post-Mutation File Integrity Gate

Immediately after tool execution (when in MITM decoder mode and `recoveryAttempts < 3`), `runLoop` runs `checkFileIntegrity` ([mitm-coordinator.ts](../src/main/services/agent/mitm-coordinator.ts)) on every successfully written or patched file:

| File Type | Check Performed |
| :--- | :--- |
| All files | Exists on disk and is non-empty (not 0 bytes / whitespace-only). |
| `.json` | `JSON.parse(content)` succeeds. |
| `.html` / `.htm` | If `<!doctype html` or `<html` is present, verifies closing `</body>` or `</html>` exists (catches truncation). |
| `.py` | `python3 -m py_compile <file>` (5 s timeout). |
| `.js` / `.mjs` / `.cjs` | `node --check <file>` (5 s timeout). |

If any file fails integrity verification, the orchestrator increments `recoveryAttempts`, posts a warning to the timeline, builds `buildErrorFollowUpPrompt` (including the broken file snippet and any failed tool outputs), and **loops back to Web Chat** for a targeted fix.

---

## 11. Stage 7: Tool-Result Budgeting & Follow-Up Decision

If all mutated files pass integrity checks, `runLoop` calls `decideFollowUpWithLocalLlm` ([local-decoder.ts](../src/main/services/agent/local-decoder.ts)).

### 11.1 Tool-Result Preparation (`prepareNaturalToolResults`)
Before anything is sent back to Web Chat:
1. **File Reads Stay 100% Verbatim**: Results from `read_file`, `read_file_full`, `copy_file_to_chat`, and `run_command` running `cat`/`sed`/`head`/`tail`/`nl`/`bat` (`isFileReadToolResult`) are **never** summarized by an LLM.
2. **Verbose Non-File Outputs Are Condensed**: Any other tool output exceeding `MAX_NON_FILE_RESULT_CHARS` (`2,000` chars)—such as long test logs or build outputs—is condensed via `summarizeLargeToolResult` (preserving every error, failing test name, exit code, and `file:line`; falls back to head+tail truncation if the coordinator LLM fails).
3. **Water-Filling Turn Budget (`applyWaterFillingBudget`)**: Enforces `MAX_TURN_RESULTS_CHARS` (`80,000` chars) across the turn's entries, keeping smaller entries 100% intact and only trimming oversized entries to their fair share.

### 11.2 Finish vs Follow-Up Decision
1. **Deterministic Short-Circuit (0 LLM Calls)**: Immediately returns `decision: 'follow_up'` with the exact labeled tool results whenever:
   - Any tool returned an error (`anyError`), OR
   - Any information-gathering tool ran (`read_file`, `grep_search`, `glob`, `list_directory`, `ask_user`, `git_status`, `git_diff`, `git_log`, etc.), OR
   - Only non-verification shell commands ran (e.g. `ls`, `cat`, `find`).
2. **Coordinator LLM Decision (1 Call)**: When edits/verification commands succeeded cleanly, asks the coordinator LLM to choose:
   - **`finish`**: Generates a clear user-facing summary in the user's language (what changed, how it works, how to use it). `runLoop` attaches `inspectVerification` + `buildSelfReview` (git diff summary), records the `finish` timeline item, sets session status to `idle`, and exits the loop.
   - **`follow_up`**: Generates a natural-language follow-up prompt (free of robotic metadata), which `runLoop` sanitizes with `stripAnsi` → `truncateToolResult` → `redactSecrets` and feeds into the next Web Chat turn.

---

## 12. Concrete Multi-Turn Walkthrough

Suppose the user asks: *"Handle HTTP 429 rate-limit responses in the frontend chatbot component and run the build to verify."*

1. **Stage 0**: `handleUserMessage` builds the filtered `Project Tree` and initializes `RunState`.
2. **Stage 1 (Triage — 1 coordinator call)**: Sees this is a multi-step code modification → returns:
   - `route: 'escalate_webchat'`
   - `neededFiles: ['src/components/ChatbotSection.tsx', 'package.json']`
   - `dependencyChecks: ['node -v']`
3. **Stage 2 (Context Assembly)**: Runs `node -v`, reads `ChatbotSection.tsx` (say 12 KB → truncated to 6,000 chars in prompt) and `package.json` (1 KB → full, auto-registered via `recordRead`), and appends `SIMPLE_OUTPUT_FORMAT_HINT`.
4. **Stage 3 (Web Chat Turn 1)**: Web Chat sees the truncated `ChatbotSection.tsx` and replies in prose: *"I need to inspect the fetch handler in `src/components/ChatbotSection.tsx` first."* with `Run:` + `grep -n -A 30 "fetch(" src/components/ChatbotSection.tsx`.
5. **Stage 4 (Decode — 0 ms deterministic fast-path)**: Extracts `run_command("grep -n -A 30 \"fetch(\" src/components/ChatbotSection.tsx")`.
6. **Stage 5 (Execute)**: Runs `grep`, returns the 30 lines around `fetch(`.
7. **Stage 7 (Follow-Up — deterministic short-circuit)**: Non-verification command → immediately sends the verbatim `grep` output back to Web Chat.
8. **Stage 3 (Web Chat Turn 2)**: Web Chat replies with:
   - `File: src/components/ChatbotSection.tsx` + a `<<<<<<< SEARCH / ======= / >>>>>>> REPLACE` block handling `429` + cooldown state.
   - `Run:` + `npm run build`
   - `## Usage` + `npm run dev` (example only)
9. **Stage 4 (Decode)**:
   - `extractResponseBlocks` parses the patch hunk as `BLOCK_1 (patch)` and the two bash blocks as `BLOCK_2`, `BLOCK_3`.
   - `BLOCK_3` under `## Usage` is skipped deterministically.
   - Hydrates `replace_file_content` for `ChatbotSection.tsx` + `run_command("npm run build")`.
10. **Stage 5 & 6 (Execute + Integrity)**: Applies the patch, runs `npm run build` (exit 0), verifies `ChatbotSection.tsx` is non-empty/valid.
11. **Stage 7 (Follow-Up — 1 coordinator call)**: All edits + verification succeeded → returns `decision: 'finish'` with a concise summary. `runLoop` attaches verification & self-review metadata and completes the task.

---

## 13. Key Files & Configuration Reference

| File | Responsibility |
| :--- | :--- |
| [src/main/services/agent/orchestrator.ts](../src/main/services/agent/orchestrator.ts) | Main `handleUserMessage` + `runLoop`, session locking, guards, permissions, tool execution, verification. |
| [src/main/services/agent/mitm-coordinator.ts](../src/main/services/agent/mitm-coordinator.ts) | Stage 1 triage (`triageUserTask`), `materializeDirectCalls`, `runReadOnlyDependencyChecks`, `assembleEscalationPrompt`, `checkFileIntegrity`, `buildErrorFollowUpPrompt`. |
| [src/main/services/agent/file-selector.ts](../src/main/services/agent/file-selector.ts) | BM25 pre-ranking + `gemini-decision-1` relevance scoring (`selectRelevantFilesWithDecision`) for Stage 2 context attachment. |
| [src/main/services/agent/local-decoder.ts](../src/main/services/agent/local-decoder.ts) | `extractResponseBlocks`, `decodeWithLocalLlm`, `decodeWithGatedNarrowDecoders` (Gates 1–4), `upgradePartialOverwritesToPatches`, `prepareNaturalToolResults`, `decideFollowUpWithLocalLlm`. |
| [src/main/services/local-llm/coordinator-client.ts](../src/main/services/local-llm/coordinator-client.ts) | `coordinatorChatStructured`, Gemini round-robin (`gemini-3.5-flash-lite` ↔ `gemini-3.1-flash-lite`), direct Ollama fallback. |
| [src/main/services/local-llm/decision-client.ts](../src/main/services/local-llm/decision-client.ts) | `callGeminiDecision` client targeting Gemini Decisions API (`gemini-decision-1`) for file scoring and Gate 2 bash classification. |
| [src/main/services/local-llm/ollama-client.ts](../src/main/services/local-llm/ollama-client.ts) | Local Ollama structured JSON client (`DEFAULT_OLLAMA_MODEL = 'qwen2.5:3b'`). |
| [src/main/services/agent/base-prompt.ts](../src/main/services/agent/base-prompt.ts) | `SIMPLE_OUTPUT_FORMAT_HINT` and customizable prompt templates (`custom-prompts.json`). |
| [src/main/services/agent/budget.ts](../src/main/services/agent/budget.ts) | Run & output limits (`MAX_AGENT_TURNS = 80`, `MAX_AGENT_TOOL_CALLS = 200`, `MAX_AGENT_RUN_MS = 30 min`, `MAX_TURN_RESULTS_CHARS = 80,000`, `MAX_NON_FILE_RESULT_CHARS = 2,000`). |
| [src/main/services/agent/repo-instructions.ts](../src/main/services/agent/repo-instructions.ts) | `buildWorkspaceTree` (filtered, non-dot-first, root-files-first project tree). |
| [src/main/services/web-chat/web-chat-service.ts](../src/main/services/web-chat/web-chat-service.ts) | Web Chat DOM automation entrypoint (`sendToWebChat`, provider profiles, scraping). |
| [scripts/bench-decoder.ts](../scripts/bench-decoder.ts) | Live benchmark harness for evaluating decoder accuracy & latency across Gemini round-robin and Ollama models. |

### Environment Variables

| Variable | Values / Default | Effect |
| :--- | :--- | :--- |
| `ABPP_COORDINATOR_BACKEND` | `auto` (default) \| `gemini` \| `ollama` | Selects backend for triage, summarization, and follow-up decisions. |
| `ABPP_DECODER_BACKEND` | `auto` (default) \| `gemini` \| `ollama` | Selects backend specifically for `decodeWithLocalLlm`. |
| `ABPP_COORDINATOR_MODEL` | *(unset → round-robin)* | Pins a single Gemini model instead of round-robin across `3.5` and `3.1`. |
| `GEMINI_API_KEY` | *(or app Google API key setting)* | Enables Gemini Flash-Lite cloud coordinator; omitted → uses local Ollama. |
