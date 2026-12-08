---
type: process
status: verified
verified_date: 2026-12-08
verified_commit: 35ae1c8
consumes:
  - ../objects/webchat/web-chat-service.md
  - ../objects/webchat/prompt-delivery.md
  - ../objects/webchat/provider-health.md
  - ../objects/runtime/run-state.md
produces:
  - ../objects/runtime/orchestrator.md
---

# webchat-delivery

Delivers a prompt to a consumer Web Chat provider via hidden Electron DOM automation, handles human interventions or provider fallback, and returns the scraped response.

## Input → Movement → Output

Takes `session.targetId`, `promptToDeliver`, pacing delays, and an `AbortSignal`. Runs preflight checks, injects and submits the prompt into the provider's `BrowserWindow`, monitors completion, and routes diagnostics to either immediate pause (intervention) or fallback target switching. Produces a complete `WebChatSendResult.text` ready for decoding, or a paused session state.

## Why this shape

Consumer web chat UIs lack API guarantees; gating on `needsIntervention` and `diagnostic` prevents the orchestrator from parsing login pages, CAPTCHAs, or half-streamed text as tool calls.

## Steps

1. Wait for cooldown timer (`cooldownExpiresAt`) (`src/main/services/agent/orchestrator.ts:681-686`).
2. Call `sendToWebChat` (`src/main/services/web-chat/prompt-delivery.ts:1586`) using `getWebChatProfile(targetId)` and session chat key.
3. If `!sendResult.ok && sendResult.needsIntervention`, pause session immediately and notify user (`src/main/services/agent/orchestrator.ts:716-741`).
4. If `sendResult.diagnostic && !sendResult.ok`, call `recordProviderFailure` and try `pickFallbackTarget` + `buildResumeBlock` (or retry up to 3 times) (`src/main/services/agent/orchestrator.ts:743-806`).
5. On success, call `recordProviderSuccess` and hand `sendResult.text` to the decoder (`src/main/services/agent/orchestrator.ts:838-861`).

## If you change this

- **Hits:** `tests/unit/web-chat-profiles.test.ts`, `tests/unit/web-chat-scraping.test.ts`, `tests/unit/web-chat-subservices.test.ts`, `tests/unit/provider-health.test.ts`.
- **Does not hit:** `mitm-coordinator.ts` or `coordinator-client.ts`.

## Surfaces

| Surface | Role |
| :--- | :--- |
| Hidden `BrowserWindow` (`persist:AnythingButProPlan-webchat`) | executes provider DOM scripts |
| `AgentOrchestrator.runLoop` | handles intervention, fallback, and retries |

## See

- Objects: [web-chat-service](../objects/webchat/web-chat-service.md) · [prompt-delivery](../objects/webchat/prompt-delivery.md) · [provider-health](../objects/webchat/provider-health.md)
- Source: [src/main/services/web-chat/prompt-delivery.ts](../../src/main/services/web-chat/prompt-delivery.ts)
