---
type: object
cluster: webchat
universe: live
status: verified
verified_date: 2026-12-10
verified_commit: 8b620d9
entity: src/main/services/web-chat/prompt-delivery.ts
---

# Prompt Delivery

Injects prompts into a provider's web chat DOM, waits for generation completion, detects login/CAPTCHA challenges, and returns scraped text with structured diagnostics (`prompt-delivery.ts`).

## Why this shape

Web chat UIs can stall, hit rate limits, or demand CAPTCHA/sign-in; emitting explicit `needsIntervention` and `diagnostic` flags prevents the orchestrator from feeding partial or error pages into the decoder.

## Shape

- Entrypoints: `sendToWebChat` (`:1581`), `cancelWebChat` (`:1670`), `clickContinueInWebChat` (`:1688`).
- Script builders: `buildScript` (`:57`), `buildPagePreflightScript` (`:574`), `buildSubmitStatusScript` (`:1225`), `isChallengePage` (`:535`).
- Timeouts: `PREFLIGHT_TIMEOUT_MS = 15_000` (`:563`), `SEND_SCRIPT_TIMEOUT_MS = 8.5 min` (`:564`).
- Diagnostics emitted: `'partial' | 'empty' | 'transport'`.

Citations: `src/main/services/web-chat/prompt-delivery.ts:57`, `src/main/services/web-chat/prompt-delivery.ts:535`, `src/main/services/web-chat/prompt-delivery.ts:563-574`, `src/main/services/web-chat/prompt-delivery.ts:1581`

## Connected to

- **owns:** DOM injection scripts, preflight challenge detection, send timeout and cancellation.
- **owned-by:** [web-chat-service.md](web-chat-service.md).
- **joins:** [orchestrator.md](../runtime/orchestrator.md), [provider-health.md](provider-health.md).
- **looks-like-but-is-not:** `local-decoder.ts` (never parses Markdown actions; only delivers prompt and returns raw text).

## If you change this

- **Hits:** `tests/unit/web-chat-subservices.test.ts`, `tests/unit/click-targets.test.ts`, `tests/unit/target-queue.test.ts` (assert generated script source strings), [processes/webchat-delivery.md](../../processes/webchat-delivery.md).
- **Does not hit:** `mitm-coordinator.ts` or `SessionRepository`.

## Surfaces

| Surface | Role |
| :--- | :--- |
| `AgentOrchestrator.runLoop` | calls `sendToWebChat` each turn |
| Electron `BrowserWindow.webContents` | executes injected JS |

## See

- Source: [src/main/services/web-chat/prompt-delivery.ts](../../../src/main/services/web-chat/prompt-delivery.ts)
