import { BrowserWindow } from "electron";
import type {
  InterventionType,
  WebChatSendResult,
  WebChatTargetId,
} from "@shared/types";
import { getWebChatProfile, type WebChatProfile } from "./profiles";
import {
  ensureWindow,
  getAllWindows,
  getWindow,
  getChatKeyForWindow,
  getWindowTarget,
  previewChatKey,
  resolveChatKey,
  scrollChatWindowToBottom,
  describe,
} from "./window-manager";
import {
  setStatus,
  ensureStatusPoller,
  markGenerationObserved,
  resetIdleStreak,
  IDLE_CONFIRMATION_THRESHOLD,
} from "./status-tracker";
import {
  buildCleanAssistantTextFunction,
  readReplyViaCopy,
  recordLastResponses,
  scrapeLatestAssistantResponse,
} from "./response-extractor";
import { NotificationService } from "../notification/notification-service";
import { getTargetQueue } from "./target-queue";
import {
  getClickTarget,
  pasteIntoAt,
  clickAt,
  copyFromAt,
  CLICK_CLIPBOARD_SETTLE_MS,
} from "./click-targets";

export const UPLOAD_GRACE_MS = 10_000;
export const WEB_CHAT_PROMPT_COOLDOWN_MS = 1000;

/**
 * Coordinate-click delivery is dormant. Flip to true to drive a provider with
 * saved mouse coordinates instead of the profile's DOM selectors. While false,
 * the DOM path always runs regardless of any saved coordinates.
 */
export const USE_COORDINATE_DELIVERY = false;

export interface WebChatDocumentResult extends WebChatSendResult {
  /** True when the document itself was attached, false when only text went. */
  attached: boolean;
}

const lastPromptSentTimes = new Map<WebChatTargetId, number>();

/**
 * The page-side driver script executed inside the chat site via `executeJavaScript`.
 */
export function buildScript(
  target: WebChatProfile,
  prompt: string,
  sendDelayMs: number = 1000,
  randomMinMs: number = 50,
  randomMaxMs: number = 150,
  submitPlan: { trustedSubmit?: boolean; baseline?: { count: number; text: string } | null } = {},
): string {
  const trustedSubmit = submitPlan.trustedSubmit === true;
  const resumeBaseline = submitPlan.baseline ?? null;
  return `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const queryFirst = (sels) => {
    for (const s of sels) {
      try { const el = document.querySelector(s); if (el) return el; } catch {}
    }
    return null;
  };
  const queryTopLevelTurns = (sels) => {
    try {
      const list = Array.isArray(sels) ? sels : [sels];
      for (const sel of list) {
        const raw = Array.from(document.querySelectorAll(sel));
        if (raw.length > 0) {
          const rawSet = new Set(raw);
          return raw.filter((node) => {
            let p = node.parentElement;
            while (p) {
              if (rawSet.has(p)) return false;
              p = p.parentElement;
            }
            return true;
          });
        }
      }
      return [];
    } catch {
      return [];
    }
  };
  const queryAll = queryTopLevelTurns;

  const scrollToBottom = () => {
    try {
      window.scrollTo({ top: document.body.scrollHeight || document.documentElement.scrollHeight, behavior: 'instant' });
      if (document.documentElement) document.documentElement.scrollTop = document.documentElement.scrollHeight;
      if (document.body) document.body.scrollTop = document.body.scrollHeight;

      const all = document.querySelectorAll(
        'main, [class*="react-scroll-to-bottom" i], [class*="overflow" i], [class*="chat" i], [class*="conversation" i], [class*="message" i], [role="presentation"], [role="main"]'
      );
      for (const el of all) {
        if (el.scrollHeight > el.clientHeight && el.clientHeight > 80) {
          const style = window.getComputedStyle(el);
          const oy = style.overflowY;
          if (oy === 'auto' || oy === 'scroll' || oy === 'overlay' || el.tagName === 'MAIN') {
            const orig = el.style.scrollBehavior;
            el.style.scrollBehavior = 'auto';
            el.scrollTop = el.scrollHeight;
            if (orig) el.style.scrollBehavior = orig;
            else el.style.removeProperty('scroll-behavior');
          }
        }
      }

      const bottomEl = document.querySelector(
        'form, [class*="composer" i], footer, #prompt-textarea, .chat-input-editor, [class*="chat-input" i], [class*="bottom" i]'
      );
      if (bottomEl) {
        try { bottomEl.scrollIntoView({ behavior: 'instant', block: 'end' }); } catch {}
      }

      const downBtns = document.querySelectorAll(
        'button[aria-label*="bottom" i], button[aria-label*="scroll" i], button[aria-label*="向下" i], button[aria-label*="底部" i], [class*="scroll-to-bottom" i], [class*="scroll-bottom" i], [class*="scroll-down" i]'
      );
      for (const b of downBtns) {
        if (b.offsetParent !== null || b.offsetWidth > 0) {
          try { b.click(); } catch {}
        }
      }
    } catch {}
  };

  ${buildCleanAssistantTextFunction(target)}

  const inputSels = ${JSON.stringify(target.inputSelectors)};
  const sendSels = ${JSON.stringify(target.sendSelectors)};
  const respSels = ${JSON.stringify(target.responseSelectors)};
  const stopSels = ${JSON.stringify(target.stopSelectors)};
  const prompt = ${JSON.stringify(prompt)};

  window.__AnythingButProPlanWebChatAbort = false;
  window.__AnythingButProPlanWebChatStatus = 'working';
  const aborted = () => window.__AnythingButProPlanWebChatAbort === true;

  let input = null;
  for (let i = 0; i < 80; i++) {
    if (aborted()) return { ok: false, error: 'Cancelled.' };
    input = queryFirst(inputSels);
    if (input) break;
    await sleep(250);
  }
  if (!input) {
    return { ok: false, error: 'Could not find the chat input. Are you signed in?' };
  }

  ${
    resumeBaseline
      ? ''
      : `
  // Clear any stale draft left in the composer from a previous attempt before
  // injecting, so the persisted partition never leaves a duplicate prompt.
  try {
    input.focus();
    const tag = (input.tagName || '').toLowerCase();
    if (tag === 'textarea' || tag === 'input') {
      input.value = '';
    } else if ((input.innerText || input.textContent || '').length > 0) {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(input);
      sel.removeAllRanges();
      sel.addRange(range);
      try { document.execCommand('delete', false); } catch (e) {}
    }
  } catch (e) {}

  // --- Provider-specific input injection ---
  ${target.getInjectPromptScript("prompt")}

  // Verify the composer actually received the text before submitting. A hidden
  // or unfocused window can silently drop an injection; failing here surfaces a
  // real error instead of an empty send that only times out much later.
  const composerText = (r) => {
    if (!r) return "";
    const tag = (r.tagName || "").toLowerCase();
    if (tag === "textarea" || tag === "input") return r.value || "";
    return r.innerText || r.textContent || "";
  };
  if (composerText(input).trim().length === 0) {
    return { ok: false, error: 'Prompt injection produced an empty composer (the editor did not accept the text).', diagnostic: 'transport' };
  }
  `
  }

  ${
    trustedSubmit && !resumeBaseline
      ? `
  // Trusted-submit provider: the composer is filled but the send control only
  // responds to a real main-process input event, which page JS cannot forge.
  // Hand back the pre-submit baseline so the follow-up monitoring pass can
  // diff against it after the main process presses Enter.
  const preSubmitNodes = queryAll(respSels);
  input.focus();
  return {
    ok: false,
    needsTrustedSubmit: true,
    baseline: {
      count: preSubmitNodes.length,
      text: preSubmitNodes.length > 0 ? cleanAssistantText(preSubmitNodes[preSubmitNodes.length - 1]) : '',
    },
  };
  `
      : ''
  }

  // Pacing: Wait configured delay + configurable random jitter after putting prompt into input before clicking send
  const minJitter = ${Math.max(0, randomMinMs)};
  const maxJitter = Math.max(minJitter, ${Math.max(0, randomMaxMs)});
  const jitter = maxJitter > minJitter
    ? Math.floor(Math.random() * (maxJitter - minJitter + 1)) + minJitter
    : minJitter;
  await sleep(${Math.max(50, sendDelayMs)} + jitter);
  if (aborted()) return { ok: false, error: 'Cancelled.' };

  // Snapshot the transcript before submitting. On a trusted-submit resume the
  // snapshot was captured by the injection pass and handed back, because by now
  // the new turn may already be rendering.
  const baselineNodes = ${resumeBaseline ? 'null' : 'queryAll(respSels)'};
  const baselineCount = ${resumeBaseline ? JSON.stringify(resumeBaseline.count) : 'baselineNodes.length'};
  const baselineText = ${
    resumeBaseline
      ? JSON.stringify(resumeBaseline.text)
      : `baselineNodes.length > 0
      ? cleanAssistantText(baselineNodes[baselineNodes.length - 1])
      : ''`
  };

  // --- Provider-specific submit trigger ---
  ${
    resumeBaseline
      ? ''
      : `${target.getSubmitScript()}`
  }

  // Pacing: Wait 1 second after clicking send before polling/monitoring
  await sleep(1000);
  scrollToBottom();

  const isGenerating = () => {
    ${target.getIsGeneratingScript()}
  };

  const isPaused = () => {
    ${target.getIsPausedScript()}
  };

  const hasStoppedSign = () => {
    ${target.getHasStoppedSignScript ? target.getHasStoppedSignScript() : 'return false;'}
  };

  const isBusyIndicator = () => {
    ${target.getIsBusyScript()}
  };

  const clickElement = (el) => {
    if (!el) return;
    try {
      el.scrollIntoView({ behavior: 'instant', block: 'nearest' });
      const opts = { bubbles: true, cancelable: true, view: window };
      el.dispatchEvent(new PointerEvent('pointerdown', opts));
      el.dispatchEvent(new MouseEvent('mousedown', opts));
      el.dispatchEvent(new PointerEvent('pointerup', opts));
      el.dispatchEvent(new MouseEvent('mouseup', opts));
      el.dispatchEvent(new MouseEvent('click', opts));
      if (typeof el.click === 'function') el.click();
    } catch (e) {
      try { el.click(); } catch {}
    }
  };

  const isErrorCheck = () => {
    ${
      target.getIsErrorScript
        ? target.getIsErrorScript()
        : `
    const BUSY = /server is (?:busy|overloaded|temporarily unavailable)|too many requests|rate limit|something went wrong|network error|failed to fetch|请稍后重试|服务器繁忙|服务繁忙/i;
    const CHALLENGE = /captcha|turnstile|verify (?:you are )?human|unusual traffic|security check|人机验证|安全验证/i;
    const els = document.querySelectorAll('[role="alert"], [class*="error" i], [class*="toast" i], [class*="captcha" i]');
    for (const el of els) {
      if (el.offsetParent !== null) {
        const text = (el.textContent || '').trim();
        if (text && text.length < 500 && (BUSY.test(text) || CHALLENGE.test(text))) return text;
      }
    }
    return null;
    `
    }
  };

  const started = Date.now();
  const MAX_MS = 8 * 60 * 1000;
  let lastText = '';
  let stableMs = 0;
  let sawAny = false;
  let continueClickAttempts = 0;
  let consecutiveStuckContinueClicks = 0;
  let textAtLastContinueClick = '';
  let wasStoppedEver = false;

  await sleep(900);
  while (Date.now() - started < MAX_MS) {
    if (aborted()) {
      window.__AnythingButProPlanWebChatStatus = 'idle';
      return { ok: false, error: 'Cancelled.' };
    }
    await sleep(500);

    const errText = isErrorCheck();
    if (errText) {
      window.__AnythingButProPlanWebChatStatus = 'error';
      return {
        ok: false,
        needsIntervention: true,
        interventionType: 'server_busy',
        error: errText,
      };
    }

    const nodes = queryAll(respSels);
    let lastNodeText = '';
    for (let i = nodes.length - 1; i >= 0; i--) {
      const candidate = cleanAssistantText(nodes[i]);
      if (candidate && candidate.trim().length > 0) {
        lastNodeText = candidate;
        break;
      }
    }
    const hasNewTurn =
      nodes.length > baselineCount || lastNodeText !== baselineText;
    if (!hasNewTurn) {
      window.__AnythingButProPlanWebChatStatus = 'working';
      continue;
    }

    const current = lastNodeText;
    if (!current || current === baselineText) {
      window.__AnythingButProPlanWebChatStatus = 'working';
      continue;
    }
    sawAny = true;
    scrollToBottom();

    const generating = isGenerating();
    let pauseBtn = isPaused();
    const stopped = hasStoppedSign();
    if (stopped) wasStoppedEver = true;

    // If generation has a stopped sign and no continue button immediately found, wait/poll briefly for it to render
    if (stopped && !pauseBtn) {
      for (let sAttempt = 0; sAttempt < 4; sAttempt++) {
        await sleep(300);
        pauseBtn = isPaused();
        if (pauseBtn) break;
      }
    }

    if (pauseBtn) {
      continueClickAttempts++;
      if (current === textAtLastContinueClick) {
        consecutiveStuckContinueClicks++;
      } else {
        consecutiveStuckContinueClicks = 0;
        textAtLastContinueClick = current;
      }
      clickElement(pauseBtn);
      stableMs = 0;
      window.__AnythingButProPlanWebChatStatus = 'working';
      await sleep(1200);
      if (consecutiveStuckContinueClicks >= 4) {
        window.__AnythingButProPlanWebChatStatus = 'paused';
        return {
          ok: false,
          needsIntervention: true,
          interventionType: 'continue_needed',
          error: 'Generation paused and requires manual continuation in web chat.',
        };
      }
      continue;
    }
    const paused = !!pauseBtn;
    const busy = isBusyIndicator();
    window.__AnythingButProPlanWebChatStatus = (paused || generating || busy) ? (paused ? 'paused' : 'working') : 'working';

    const sendBtnNow = queryFirst(sendSels);
    const sendReady = sendBtnNow && !sendBtnNow.disabled && sendBtnNow.getAttribute('aria-disabled') !== 'true';

    if (
      current === lastText &&
      !generating &&
      !paused &&
      !busy
    ) {
      const hasCompleteToolJson = /"tool_call_name"\s*:\s*"[^"]+"/i.test(current);
      const targetStableMs = (sendReady || hasCompleteToolJson) ? 1000 : 1500;

      stableMs += 500;
      if (stableMs >= targetStableMs) {
        await sleep(1000);
        scrollToBottom();
        await sleep(250);
        scrollToBottom();
        await sleep(500);
        scrollToBottom();
        window.__AnythingButProPlanWebChatStatus = 'idle';
        return {
          ok: true,
          stable: true,
          text: current,
          wasStopped: wasStoppedEver,
          continueClickCount: continueClickAttempts,
        };
      }
    } else {
      stableMs = 0;
    }
    lastText = current;
  }

  window.__AnythingButProPlanWebChatStatus = 'idle';
  scrollToBottom();
  await sleep(250);
  scrollToBottom();
  if (sawAny) return {
    ok: true,
    stable: false,
    text: lastText,
    wasStopped: wasStoppedEver,
    continueClickCount: continueClickAttempts,
  };
  return { ok: false, error: 'Timed out waiting for a response.' };
})()`;
}

export async function attachFile(
  win: BrowserWindow,
  target: WebChatProfile,
  absolutePath: string,
): Promise<boolean> {
  const debugger_ = win.webContents.debugger;
  try {
    if (!debugger_.isAttached()) debugger_.attach("1.3");
    await debugger_.sendCommand("DOM.enable");
    const document_ = (await debugger_.sendCommand("DOM.getDocument", {
      depth: -1,
      pierce: true,
    })) as { root?: { nodeId?: number } };
    const rootId = document_.root?.nodeId;
    if (rootId === undefined) return false;

    for (const selector of target.fileSelectors ?? ['input[type="file"]']) {
      const found = (await debugger_.sendCommand("DOM.querySelector", {
        nodeId: rootId,
        selector,
      })) as { nodeId?: number };
      if (found.nodeId === undefined || found.nodeId === 0) continue;
      await debugger_.sendCommand("DOM.setFileInputFiles", {
        files: [absolutePath],
        nodeId: found.nodeId,
      });
      return true;
    }
    return false;
  } catch (error) {
    console.warn(
      `Could not attach a file to ${target.label}:`,
      describe(error),
    );
    return false;
  }
}

export async function waitForUploadSettle(
  win: BrowserWindow,
  _target: WebChatProfile,
): Promise<boolean> {
  const script = `(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const indicators = [
      '[role="progressbar"]',
      '[aria-busy="true"]',
      'div[class*="uploading"]',
      'div[class*="upload-progress"]',
      'div[class*="file-upload"][class*="loading"]',
    ];
    const busy = () => {
      for (const s of indicators) {
        try {
          const el = document.querySelector(s);
          if (el && el.offsetParent !== null) return true;
        } catch {}
      }
      return false;
    };
    const start = Date.now();
    let seen = false;
    while (Date.now() - start < 1500) {
      if (busy()) { seen = true; break; }
      await sleep(100);
    }
    if (!seen) return false;
    while (busy() && Date.now() - start < 60000) await sleep(200);
    return true;
  })()`;
  try {
    const settled = (await win.webContents.executeJavaScript(script, true)) as
      | boolean
      | undefined;
    return settled === true;
  } catch {
    return false;
  }
}

/**
 * Detects whether scraped text represents an external Cloudflare/captcha/login challenge page,
 * rather than chat text or model-generated code (e.g. HTML in a write_file tool call).
 */
export function isChallengePage(text: string): boolean {
  if (!text) return false;
  const trimmed = text.trim();

  // 1. If the text contains a valid tool call or markdown code blocks, it is model output, NOT a challenge page
  if (
    /"tool_call_name"\s*:\s*"[^"]+"/i.test(trimmed) ||
    /"parameter"\s*:\s*\{/i.test(trimmed) ||
    /```[a-z]*[\s\S]*?```/i.test(trimmed)
  ) {
    return false;
  }

  // 2. Check if the root scraped text is an HTML document
  const isHtmlRoot = /^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed);
  if (!isHtmlRoot) return false;

  // 3. Check for challenge / bot verification markers or lack of chat container
  const isChallenge =
    /cf-browser-verification|challenge-platform|cf_chl_|turnstile|just a moment\.\.\.|attention required!|security check|cloudflare/i.test(
      trimmed,
    );
  const hasAssistantChat =
    /class="[^"]*(?:message|chat|prose|markdown|assistant)[^"]*"/i.test(trimmed);

  return isChallenge || !hasAssistantChat;
}

export const PREFLIGHT_TIMEOUT_MS = 15_000;
export const SEND_SCRIPT_TIMEOUT_MS = 8 * 60 * 1000 + 30_000;

const DEFAULT_LOGIN_URL_PATTERN = '/(?:sign[_-]?in|log[_-]?in|auth)(?:[/?#]|$)';

/**
 * Detect the two states that make a send impossible: the provider is showing
 * its sign-in page, or the composer never rendered. Runs before the long
 * delivery script so a logged-out window fails in seconds with an actionable
 * intervention instead of retrying blind for minutes.
 */
export function buildPagePreflightScript(target: WebChatProfile): string {
  return `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const inputSels = ${JSON.stringify(target.inputSelectors)};
  const findInput = () => {
    for (const sel of inputSels) {
      try { const el = document.querySelector(sel); if (el) return el; } catch {}
    }
    return null;
  };
  // Give a slow hydration a moment before concluding the composer is absent.
  let input = findInput();
  const deadline = Date.now() + 8000;
  while (!input && Date.now() < deadline) {
    await sleep(250);
    input = findInput();
  }
  const url = location.href || '';
  const bodyText = (document.body && document.body.innerText || '').slice(0, 2000);
  const loginUrl = new RegExp(${JSON.stringify(target.loginUrlPattern ?? DEFAULT_LOGIN_URL_PATTERN)}, 'i').test(url);
  const passwordField = !!document.querySelector('input[type="password"]');
  const loginText = /(?:^|\\n)\\s*(?:sign in|sign up|log in|login|create (?:an )?account|continue with google|forgot password|password|登录|注册)/i.test(bodyText);
  return {
    hasInput: !!input,
    loginRequired: !input && (loginUrl || passwordField || loginText),
    url,
    title: document.title || '',
  };
})()`;
}

/** Bound a page call: a navigation or hung renderer must not block the run forever. */
async function executeJavaScriptWithTimeout<T>(
  win: BrowserWindow,
  script: string,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      win.webContents.executeJavaScript(script, true) as Promise<T>,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function revealWindow(win: BrowserWindow, target: WebChatProfile): void {
  try {
    if (win.isDestroyed()) return;
    win.show();
    win.focus();
    void scrollChatWindowToBottom(win, target);
  } catch {
    // Window is closing; the intervention banner still explains what happened.
  }
}

function loginRequiredResult(target: WebChatProfile): WebChatSendResult {
  const message = `${target.label} is not signed in. Log in in the opened ${target.label} window, then send your message again.`;
  NotificationService.triggerIntervention({
    targetId: target.id,
    type: 'login_required',
    title: `${target.label} Login Required`,
    message,
  });
  return {
    ok: false,
    error: `${target.label} requires manual intervention: not signed in. ${message}`,
    needsIntervention: true,
    interventionType: 'login_required',
  };
}

async function deliverByCoordinates(
  win: BrowserWindow,
  target: WebChatProfile,
  prompt: string,
  signal?: AbortSignal,
): Promise<WebChatSendResult | null> {
  const inputTarget = getClickTarget(target.id, 'input');
  const sendTarget = getClickTarget(target.id, 'send');
  // Not in coordinate mode at all → let the selector-based path handle it.
  if (!inputTarget && !sendTarget) return null;

  if (signal?.aborted) return { ok: false, error: 'Cancelled.', diagnostic: 'transport' };

  if (!inputTarget || !sendTarget) {
    // Saved one but not the other: coordinate mode is incomplete. Per spec this
    // is a hard failure — never fall back to selectors once a coordinate exists.
    const message = `${target.label} coordinate mode is incomplete: ${!inputTarget ? 'input' : 'send'} coordinate is missing. Save it in Tools & Delays → Coordinates, or clear all coordinates to use selector mode.`;
    NotificationService.triggerIntervention({
      targetId: target.id,
      type: 'continue_needed',
      title: `${target.label} Coordinates Incomplete`,
      message,
    });
    return { ok: false, error: message, needsIntervention: true, interventionType: 'continue_needed' };
  }

  // Ensure the window holds OS focus. ProseMirror editors ignore pastes when
  // the window has not received a real focus event; a hidden/unfocused
  // BrowserWindow produces an "input box stays empty" symptom.
  try {
    win.show();
    win.focus();
    win.webContents.focus();
  } catch {}
  await new Promise((r) => setTimeout(r, 150));

  // The operator's requested sequence starts with an explicit click on the
  // input box. Even if pasteIntoAt does its own click, a redundant click on a
  // contenteditable is harmless and guarantees the caret lands inside the
  // editor before the paste is dispatched.
  await clickAt(win, inputTarget.x, inputTarget.y);
  await new Promise((r) => setTimeout(r, 200));
  if (signal?.aborted) return { ok: false, error: 'Cancelled.', diagnostic: 'transport' };

  const composerHasText = async (): Promise<boolean> => {
    try {
      const result = await win.webContents.executeJavaScript(
        `(() => {
          const sels = ${JSON.stringify(target.inputSelectors)};
          for (const s of sels) {
            try {
              const el = document.querySelector(s);
              if (!el) continue;
              const tag = (el.tagName || '').toLowerCase();
              if (tag === 'textarea' || tag === 'input') return (el.value || '').trim().length > 0;
              return (el.innerText || el.textContent || '').trim().length > 0;
            } catch {}
          }
          return false;
        })()`,
        true,
      );
      return result === true;
    } catch {
      return false;
    }
  };

  const pasted = await pasteIntoAt(win, inputTarget, prompt);
  if (!pasted) {
    return { ok: false, error: `${target.label} could not paste into the saved input coordinate.`, diagnostic: 'transport' };
  }
  await new Promise((r) => setTimeout(r, 200));

  // pasteIntoAt can report success while the editor silently dropped the
  // paste (focus race, ProseMirror state not yet hydrated). Verify the
  // composer actually holds text; if not, fall back to Electron's
  // insertText, which fires through the same pipeline as native typing and
  // always updates ProseMirror's internal state.
  if (!(await composerHasText())) {
    try {
      await clickAt(win, inputTarget.x, inputTarget.y);
      await new Promise((r) => setTimeout(r, 100));
      await win.webContents.insertText(prompt);
      await new Promise((r) => setTimeout(r, 250));
    } catch {}
    if (!(await composerHasText())) {
      return {
        ok: false,
        error: `${target.label} composer stayed empty after coordinate paste + insertText fallback. Check that the saved input coordinate really lands inside the editor.`,
        diagnostic: 'transport',
      };
    }
  }
  if (signal?.aborted) return { ok: false, error: 'Cancelled.', diagnostic: 'transport' };

  // Baseline count of assistant turns so we can distinguish a genuinely new
  // response from a stale turn left over from an earlier send.
  const countAssistantTurns = async (): Promise<number> => {
    try {
      return (await win.webContents.executeJavaScript(
        `(() => {
          const sels = ${JSON.stringify(target.responseSelectors)};
          let n = 0;
          for (const s of sels) { try { const c = document.querySelectorAll(s).length; if (c > n) n = c; } catch {} }
          return n;
        })()`,
        true,
      )) as number;
    } catch {
      return 0;
    }
  };
  const baselineTurns = await countAssistantTurns();

  const clicked = await clickAt(win, sendTarget.x, sendTarget.y);
  if (!clicked) {
    return { ok: false, error: `${target.label} could not click the saved send coordinate.`, diagnostic: 'transport' };
  }

  // Wait for generation to start, then finish. Two independent signals:
  //  - stop button visible → generation is running (sawGenerating)
  //  - assistant turn count increased with no stop button → generation done
  // Bail out after 60s if neither fires: that means the send click was a
  // silent no-op (the prompt is still in the composer).
  const deadline = Date.now() + SEND_SCRIPT_TIMEOUT_MS;
  const sendAttemptAt = Date.now();
  let sawGenerating = false;
  try {
    while (Date.now() < deadline) {
      if (signal?.aborted) return { ok: false, error: 'Cancelled.', diagnostic: 'transport' };
      await new Promise((r) => setTimeout(r, 1500));
      const generating = (await win.webContents.executeJavaScript(
        `(() => { const stopSels = ${JSON.stringify(target.stopSelectors)}; for (const s of stopSels) { try { const el = document.querySelector(s); if (el && el.offsetParent !== null) return true; } catch {} } return false; })()`,
        true,
      )) as boolean;

      if (generating) {
        sawGenerating = true;
        markGenerationObserved(target.id, true);
        continue;
      }
      if (sawGenerating) break;

      // Stop button is not visible. If a new assistant turn exists, the
      // generation may have finished between polls (short responses).
      const nowTurns = await countAssistantTurns();
      if (nowTurns > baselineTurns) break;

      if (Date.now() - sendAttemptAt > 60_000) {
        return {
          ok: false,
          error: `${target.label} did not start generating within 60s of clicking the send coordinate. The prompt may still be sitting in the composer — verify the saved send coordinate lands on the send button.`,
          diagnostic: 'transport',
        };
      }
    }
  } catch {
    // Fall through to a best-effort scrape.
  }

  // Guard against cross-turn pollution: if we never saw generation AND no new
  // assistant turn appeared, scraping would return the *previous* response.
  // Fail loudly instead of feeding a stale reply into the orchestrator.
  const finalTurns = await countAssistantTurns();
  if (!sawGenerating && finalTurns <= baselineTurns) {
    return {
      ok: false,
      error: `${target.label} produced no new assistant turn after clicking send. The send click was a no-op — the prompt is still in the composer.`,
      diagnostic: 'transport',
    };
  }

  void scrollChatWindowToBottom(win, target);
  await new Promise((r) => setTimeout(r, CLICK_CLIPBOARD_SETTLE_MS));

  // Preferred extraction: click the saved copy-button coordinate. ChatGPT
  // emits canonical markdown through its own Copy action, which is cleaner
  // than DOM scraping and matches exactly what the operator asked for.
  const copyTarget = getClickTarget(target.id, 'copy');
  if (copyTarget) {
    try {
      const fromCopyBtn = await copyFromAt(win, copyTarget);
      const trimmed = (fromCopyBtn ?? '').trim();
      if (trimmed) {
        recordLastResponses(getChatKeyForWindow(win) ?? target.id, trimmed, trimmed);
        return { ok: true, text: trimmed };
      }
    } catch {
      // Fall through to DOM scrape.
    }
  }

  const scraped = await scrapeLatestAssistantResponse(win, target);
  const text = (scraped ?? '').trim();
  if (!text) {
    return { ok: false, error: `${target.label} returned no readable response after coordinate send.`, diagnostic: 'empty' };
  }
  recordLastResponses(getChatKeyForWindow(win) ?? target.id, text, text);
  return { ok: true, text };
}

/**
 * Drives prompt injection and submission using Chrome DevTools Protocol (CDP).
 * This sends hardware-level trusted input events ('Input.insertText' and
 * 'Input.dispatchKeyEvent') directly into Chromium's input pipeline.
 * Bypasses synthetic JS limitations in ProseMirror / React (e.g. ChatGPT)
 * and works reliably even when the BrowserWindow is hidden or unfocused.
 */
async function deliverViaCdp(
  win: BrowserWindow,
  target: WebChatProfile,
  prompt: string,
  sendDelayMs: number = 1000,
  randomMinMs: number = 50,
  randomMaxMs: number = 150,
  signal?: AbortSignal,
): Promise<WebChatSendResult> {
  if (signal?.aborted) return { ok: false, error: 'Cancelled.', diagnostic: 'transport' };

  const dbg = win.webContents.debugger;
  try {
    if (!dbg.isAttached()) {
      dbg.attach('1.3');
    }
  } catch (err) {
    return {
      ok: false,
      error: `Could not attach CDP debugger: ${describe(err)}`,
      diagnostic: 'transport',
    };
  }

  try {
    await dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  } catch {}

  try {
    win.show();
    win.focus();
    win.webContents.focus();
  } catch {}

  // 1. Focus input in the page
  const focusResult = (await win.webContents
    .executeJavaScript(
      `(() => {
        const sels = ${JSON.stringify(target.inputSelectors)};
        for (const s of sels) {
          try {
            const el = document.querySelector(s);
            if (el) {
              el.focus();
              return { ok: true, selector: s };
            }
          } catch {}
        }
        return { ok: false };
      })()`,
      true,
    )
    .catch(() => ({ ok: false }))) as { ok: boolean };

  if (!focusResult.ok) {
    return {
      ok: false,
      error: `Could not find the chat input for ${target.label}. Are you signed in?`,
      diagnostic: 'transport',
    };
  }
  await new Promise((r) => setTimeout(r, 120));
  if (signal?.aborted) return { ok: false, error: 'Cancelled.', diagnostic: 'transport' };

  // 2. Clear any stale draft in the composer (Select All + Delete/Backspace)
  const mod = process.platform === 'darwin' ? 8 : 2; // Meta=8, Control=2
  try {
    await dbg.sendCommand('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'a',
      code: 'KeyA',
      modifiers: mod,
    });
    await dbg.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'a',
      code: 'KeyA',
      modifiers: mod,
    });
    await dbg.sendCommand('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Backspace',
      code: 'Backspace',
      windowsVirtualKeyCode: 8,
    });
    await dbg.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Backspace',
      code: 'Backspace',
      windowsVirtualKeyCode: 8,
    });
  } catch {}
  await new Promise((r) => setTimeout(r, 50));

  // 3. Insert prompt text via CDP Input.insertText
  try {
    await dbg.sendCommand('Input.insertText', { text: prompt });
  } catch (err) {
    return {
      ok: false,
      error: `CDP Input.insertText failed: ${describe(err)}`,
      diagnostic: 'transport',
    };
  }
  await new Promise((r) => setTimeout(r, 200));

  // 4. Verify composer received the text
  const verifyScript = `(() => {
    const sels = ${JSON.stringify(target.inputSelectors)};
    const getVal = (el) => {
      if (!el) return '';
      const tag = (el.tagName || '').toLowerCase();
      if (tag === 'textarea' || tag === 'input') return el.value || '';
      return el.innerText || el.textContent || '';
    };
    for (const s of sels) {
      try {
        const el = document.querySelector(s);
        if (el && getVal(el).trim().length > 0) return true;
      } catch {}
    }
    return false;
  })()`;
  let hasText = (await win.webContents.executeJavaScript(verifyScript, true).catch(() => false)) as boolean;
  if (!hasText) {
    try {
      await win.webContents.insertText(prompt);
      await new Promise((r) => setTimeout(r, 250));
      hasText = (await win.webContents.executeJavaScript(verifyScript, true).catch(() => false)) as boolean;
    } catch {}
  }
  if (!hasText) {
    return {
      ok: false,
      error: `${target.label} composer stayed empty after CDP input injection.`,
      diagnostic: 'transport',
    };
  }

  // 5. Pre-submit baseline of assistant turns
  const getBaselineScript = `(() => {
    ${buildCleanAssistantTextFunction(target)}
    const respSels = ${JSON.stringify(target.responseSelectors)};
    const queryTopLevelTurns = (sels) => {
      try {
        const list = Array.isArray(sels) ? sels : [sels];
        for (const sel of list) {
          const raw = Array.from(document.querySelectorAll(sel));
          if (raw.length > 0) {
            const rawSet = new Set(raw);
            return raw.filter((node) => {
              let p = node.parentElement;
              while (p) {
                if (rawSet.has(p)) return false;
                p = p.parentElement;
              }
              return true;
            });
          }
        }
        return [];
      } catch {
        return [];
      }
    };
    const nodes = queryTopLevelTurns(respSels);
    return {
      count: nodes.length,
      text: nodes.length > 0 ? cleanAssistantText(nodes[nodes.length - 1]) : '',
    };
  })()`;
  const baseline = (await win.webContents.executeJavaScript(getBaselineScript, true).catch(() => ({ count: 0, text: '' }))) as {
    count: number;
    text: string;
  };

  // 6. Pacing delay + jitter
  const minJitter = Math.max(0, randomMinMs);
  const maxJitter = Math.max(minJitter, Math.max(0, randomMaxMs));
  const jitter = maxJitter > minJitter
    ? Math.floor(Math.random() * (maxJitter - minJitter + 1)) + minJitter
    : minJitter;
  await new Promise((r) => setTimeout(r, Math.max(50, sendDelayMs) + jitter));
  if (signal?.aborted) return { ok: false, error: 'Cancelled.', diagnostic: 'transport' };

  // 7. Submit via submitViaTrustedEnter
  const submitted = await submitViaTrustedEnter(win, target);
  if (!submitted.ok) {
    return { ok: false, error: submitted.error, diagnostic: 'transport' };
  }

  // 8. Monitor generation to completion using buildScript with baseline
  const monitor = (await executeJavaScriptWithTimeout<{
    ok?: boolean;
    text?: string;
    error?: string;
    stable?: boolean;
    needsIntervention?: boolean;
    interventionType?: InterventionType;
  }>(
    win,
    buildScript(target, prompt, sendDelayMs, randomMinMs, randomMaxMs, {
      baseline,
    }),
    SEND_SCRIPT_TIMEOUT_MS,
    `${target.label} CDP monitor`,
  ));

  return await handleDeliveryResult(win, target, monitor);
}

async function deliverPrompt(
  win: BrowserWindow,
  target: WebChatProfile,
  prompt: string,
  sendDelayMs: number = 1000,
  randomMinMs: number = 50,
  randomMaxMs: number = 150,
  signal?: AbortSignal,
): Promise<WebChatSendResult> {
  if (signal?.aborted) {
    return { ok: false, error: "Cancelled.", diagnostic: "transport" };
  }
  try {
    await win.webContents.executeJavaScript(
      "window.__AnythingButProPlanWebChatAbort = false;",
      true,
    );
  } catch {
    // Page still loading
  }

  // Fail fast on a signed-out page: the long delivery script below would poll
  // for a composer that never appears, then surface as a generic transport
  // error that the orchestrator retries for minutes.
  try {
    const preflight = await executeJavaScriptWithTimeout<{
      hasInput?: boolean;
      loginRequired?: boolean;
    }>(
      win,
      buildPagePreflightScript(target),
      PREFLIGHT_TIMEOUT_MS,
      `${target.label} preflight`,
    );
    if (preflight?.loginRequired) {
      revealWindow(win, target);
      return loginRequiredResult(target);
    }
  } catch (error) {
    // Best effort: a failed preflight must not block a send that could work.
    console.warn(
      `[web-chat] Preflight failed for ${target.label}; continuing with delivery:`,
      describe(error),
    );
  }

  resetIdleStreak(target.id, 0);
  setStatus(target.id, "working");

  // Preferred for ProseMirror / React providers (e.g. ChatGPT): drive input
  // and submission via native Chrome DevTools Protocol events directly from
  // the main process.
  if (target.useCdpInjection === true) {
    const cdpDelivery = await deliverViaCdp(win, target, prompt, sendDelayMs, randomMinMs, randomMaxMs, signal);
    if (cdpDelivery.ok || cdpDelivery.needsIntervention) {
      return cdpDelivery;
    }
    console.warn(`[web-chat] CDP delivery failed for ${target.label}, falling back:`, cdpDelivery.error);
  }

  // Coordinate-driven delivery runs when the global flag is on OR the profile
  // explicitly opts in (e.g. ChatGPT's ProseMirror). If any required
  // coordinate is missing, deliverByCoordinates either returns null (no
  // coordinates saved at all → selector path handles it) or a hard failure
  // (partial coordinates → operator must complete the setup).
  if (USE_COORDINATE_DELIVERY || target.useCoordinateDelivery === true) {
    const coordinateDelivery = await deliverByCoordinates(win, target, prompt, signal);
    if (coordinateDelivery) {
      if (coordinateDelivery.needsIntervention || coordinateDelivery.ok) {
        return coordinateDelivery;
      }
      if (coordinateDelivery.error) {
        return coordinateDelivery;
      }
    }
  }

  try {
    const raw = (await executeJavaScriptWithTimeout<{
      ok?: boolean;
      text?: string;
      error?: string;
      stable?: boolean;
      needsIntervention?: boolean;
      interventionType?: InterventionType;
      needsTrustedSubmit?: boolean;
      baseline?: { count: number; text: string };
    }>(
      win,
      buildScript(target, prompt, sendDelayMs, randomMinMs, randomMaxMs, {
        trustedSubmit: target.submitViaTrustedEnter === true,
      }),
      SEND_SCRIPT_TIMEOUT_MS,
      `${target.label} send`,
    ));
    if (!raw || typeof raw !== "object") {
      return {
        ok: false,
        error: `${target.label} returned an unexpected result.`,
      };
    }

    // Trusted-submit provider: the composer is filled. Press a real Enter in
    // the main process (page JS cannot forge a trusted event), then run the
    // monitoring pass against the baseline handed back by the injection pass.
    if (raw.needsTrustedSubmit) {
      const submitted = await submitViaTrustedEnter(win, target);
      if (!submitted.ok) {
        return { ok: false, error: submitted.error, diagnostic: 'transport' };
      }
      const monitor = (await executeJavaScriptWithTimeout<{
        ok?: boolean;
        text?: string;
        error?: string;
        stable?: boolean;
        needsIntervention?: boolean;
        interventionType?: InterventionType;
      }>(
        win,
        buildScript(target, prompt, sendDelayMs, randomMinMs, randomMaxMs, {
          baseline: raw.baseline ?? null,
        }),
        SEND_SCRIPT_TIMEOUT_MS,
        `${target.label} monitor`,
      ));
      return await handleDeliveryResult(win, target, monitor);
    }

    return await handleDeliveryResult(win, target, raw);
  } catch (error) {
    return {
      ok: false,
      error: `${target.label} delivery failed: ${describe(error)}`,
    };
  }
}

/**
 * Fill the composer and submit with a real main-process input event. The page
 * script has already injected the prompt; this only needs to focus the editor
 * and dispatch trusted key events, which ChatGPT's send control requires.
 *
 * ChatGPT's send button is disabled until ProseMirror's editor state holds the
 * text. A disabled button ignores clicks, so the click-first strategy silently
 * did nothing when the injection only updated DOM (not state). A real Enter on
 * the focused editor is the documented submit path for this provider — press
 * it first, verify a new turn (or the stop button) actually appeared, and only
 * fall back to clicking an *enabled* send button. Any silent failure now
 * surfaces as a clear error instead of an 8-minute timeout.
 */
export function buildSubmitStatusScript(target: WebChatProfile): string {
  return `(() => {
    const respSels = ${JSON.stringify(target.responseSelectors)};
    let turns = 0;
    for (const s of respSels) {
      try { const n = document.querySelectorAll(s).length; if (n > turns) turns = n; } catch {}
    }
    const inputSels = ${JSON.stringify(target.inputSelectors)};
    let inputLen = 0;
    for (const s of inputSels) {
      try {
        const el = document.querySelector(s);
        if (!el) continue;
        const tag = (el.tagName || '').toLowerCase();
        const raw = tag === 'textarea' || tag === 'input' ? (el.value || '') : (el.innerText || el.textContent || '');
        inputLen = raw.trim().length;
        break;
      } catch {}
    }
    const stopSels = ${JSON.stringify(target.stopSelectors)};
    let busy = false;
    for (const s of stopSels) {
      try {
        const el = document.querySelector(s);
        if (el && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.offsetParent !== null)) { busy = true; break; }
      } catch {}
    }
    if (!busy) {
      try {
        const isGenerating = () => { ${target.getIsGeneratingScript()} };
        if (isGenerating()) busy = true;
      } catch {}
    }
    if (!busy) {
      try {
        const isBusyIndicator = () => { ${target.getIsBusyScript()} };
        if (isBusyIndicator()) busy = true;
      } catch {}
    }
    return { turns, busy, inputLen };
  })()`;
}

async function submitViaTrustedEnter(
  win: BrowserWindow,
  target: WebChatProfile,
): Promise<{ ok: boolean; error?: string }> {
  try {
    await win.webContents
      .executeJavaScript(
        `(() => {
          const sels = ${JSON.stringify(target.inputSelectors)};
          for (const s of sels) {
            try { const el = document.querySelector(s); if (el) { el.focus(); return true; } } catch {}
          }
          return false;
        })()`,
        true,
      )
      .catch(() => false);
    await new Promise((r) => setTimeout(r, 200));

    try {
      win.show();
      win.focus();
      win.webContents.focus();
    } catch {}

    // Baseline: how many assistant turns existed before we tried to submit,
    // whether generation/busy indicators were already active, and composer text length.
    const readStatusScript = buildSubmitStatusScript(target);

    const baseline = (await win.webContents
      .executeJavaScript(readStatusScript, true)
      .catch(() => ({ turns: 0, busy: false, inputLen: 0 }))) as {
      turns: number;
      busy: boolean;
      inputLen: number;
    };

    const verifySubmitted = async (): Promise<boolean> => {
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 300));
        const status = (await win.webContents
          .executeJavaScript(readStatusScript, true)
          .catch(() => baseline)) as { turns: number; busy: boolean; inputLen: number };
        if (
          status.turns > baseline.turns ||
          status.busy ||
          (baseline.inputLen > 0 && status.inputLen === 0)
        ) {
          return true;
        }
      }
      return false;
    };

    const sendEnter = async () => {
      try {
        const dbg = win.webContents.debugger;
        if (dbg && dbg.isAttached()) {
          await dbg.sendCommand('Input.dispatchKeyEvent', {
            type: 'rawKeyDown',
            key: 'Enter',
            code: 'Enter',
            windowsVirtualKeyCode: 13,
            nativeVirtualKeyCode: 13,
            text: '\r',
            unmodifiedText: '\r',
          });
          await dbg.sendCommand('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: 'Enter',
            code: 'Enter',
            windowsVirtualKeyCode: 13,
            nativeVirtualKeyCode: 13,
          });
          return;
        }
      } catch {}
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
      win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    };

    // 1) Trusted Enter — the documented submit path for ChatGPT.
    await sendEnter();
    if (await verifySubmitted()) return { ok: true };

    // 2) Real mouse click, but only on an *enabled* send button. Clicking a
    //    disabled button is a silent no-op, which is what produced the
    //    original "prompt sits in the composer forever" timeout.
    const rect = (await win.webContents
      .executeJavaScript(
        `(() => {
          const sels = ${JSON.stringify(target.sendSelectors)};
          for (const s of sels) {
            try {
              const el = document.querySelector(s);
              if (!el) continue;
              if (el.disabled === true || el.getAttribute('aria-disabled') === 'true') continue;
              const r = el.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) {
                return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
              }
            } catch {}
          }
          return null;
        })()`,
        true,
      )
      .catch(() => null)) as { x: number; y: number } | null;

    if (rect) {
      let clickedViaCdp = false;
      try {
        const dbg = win.webContents.debugger;
        if (dbg && dbg.isAttached()) {
          await dbg.sendCommand('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: rect.x,
            y: rect.y,
          });
          await dbg.sendCommand('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: rect.x,
            y: rect.y,
            button: 'left',
            clickCount: 1,
          });
          await dbg.sendCommand('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: rect.x,
            y: rect.y,
            button: 'left',
            clickCount: 1,
          });
          clickedViaCdp = true;
        }
      } catch {}

      if (!clickedViaCdp) {
        win.webContents.sendInputEvent({ type: 'mouseMove', x: rect.x, y: rect.y });
        await new Promise((r) => setTimeout(r, 60));
        win.webContents.sendInputEvent({ type: 'mouseDown', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
        await new Promise((r) => setTimeout(r, 30));
        win.webContents.sendInputEvent({ type: 'mouseUp', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
      }
      if (await verifySubmitted()) return { ok: true };
    }

    // 3) Final Enter attempt — covers the race where the button stayed disabled
    //    for a beat after the first Enter.
    await sendEnter();
    if (await verifySubmitted()) return { ok: true };

    return {
      ok: false,
      error: `${target.label} did not register the submit action (send button stayed idle and no new turn appeared).`,
    };
  } catch (error) {
    return { ok: false, error: `${target.label} trusted submit failed: ${describe(error)}` };
  }
}

async function handleDeliveryResult(
  win: BrowserWindow,
  target: WebChatProfile,
  raw: {
    ok?: boolean;
    text?: string;
    error?: string;
    stable?: boolean;
    needsIntervention?: boolean;
    interventionType?: InterventionType;
  } | null,
): Promise<WebChatSendResult> {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: `${target.label} returned an unexpected result.` };
  }
  try {
  if (!raw.ok) {
      console.warn(`[web-chat] ${target.label} delivery failed:`, raw.error, {
        needsIntervention: raw.needsIntervention,
      });
      if (raw.needsIntervention) {
        const interventionType = raw.interventionType ?? 'continue_needed';
        const interventionLabel =
          interventionType === 'continue_needed'
            ? 'Generation Paused'
            : interventionType === 'login_required'
              ? 'Login Required'
              : 'Server Busy';
        NotificationService.triggerIntervention({
          targetId: target.id,
          type: interventionType,
          title: `${target.label} ${interventionLabel}`,
          message: raw.error ?? `${target.label} requires manual intervention.`,
        });
        return {
          ok: false,
          error: raw.error ?? `${target.label} requires manual intervention.`,
          needsIntervention: true,
          interventionType,
        };
      }
      if (
        /could not find the chat input|signed in|sign[ _-]?in|log[ _-]?in|login|password/i.test(
          raw.error ?? '',
        )
      ) {
        revealWindow(win, target);
        return loginRequiredResult(target);
      }
      return {
        ok: false,
        error: raw.error ?? `${target.label} reported a failure.`,
        diagnostic: /timed out|stopped|cut off|partial/i.test(raw.error ?? '') ? 'partial' : 'transport',
      };
    }

    const scraped = typeof raw.text === "string" ? raw.text.trim() : "";
    const wasStopped = (raw as any)?.wasStopped === true;
    const continueClickCount = typeof (raw as any)?.continueClickCount === 'number' ? (raw as any).continueClickCount : 0;

    // A generation that stopped part-way (stop sign, no finish envelope) is an
    // anomaly: do not retry, do not inject anything, do not auto-continue.
    // Surface it as an intervention so the loop pauses and waits for a human.
    if (raw.stable !== true && wasStopped) {
      const message = `${target.label} generation stopped before completing the response. No action was taken. Review the chat window, then use Scrape & Continue when the response is complete.`;
      NotificationService.triggerIntervention({
        targetId: target.id,
        type: 'generation_stalled',
        title: `${target.label} Generation Stopped`,
        message,
      });
      return {
        ok: false,
        text: scraped || undefined,
        wasStopped,
        continueClickCount,
        needsIntervention: true,
        interventionType: 'generation_stalled',
        error: message,
      };
    }

    if (raw.stable === true) {
      try {
        const fromClipboard = await readReplyViaCopy(win, target, scraped);
        if (fromClipboard && fromClipboard.trim().length > 0) {
          recordLastResponses(getChatKeyForWindow(win) ?? target.id, scraped, fromClipboard);
          void scrollChatWindowToBottom(win, target);
          return { ok: true, text: fromClipboard, wasStopped, continueClickCount };
        }
      } catch {
        // Fall through
      }
    }

    if (isChallengePage(scraped)) {
      const message = `${target.label} returned an HTML document/challenge page. Solve any login or captcha challenge in the window, then use Scrape & Continue.`;
      NotificationService.triggerIntervention({
        targetId: target.id,
        type: 'login_required',
        title: `${target.label} Challenge Detected`,
        message,
      });
      return {
        ok: false,
        needsIntervention: true,
        interventionType: 'login_required',
        error: message,
      };
    }

    if (!scraped) {
      return {
        ok: false,
        error: `No response found in ${target.label}. Please try again later.`,
        diagnostic: 'empty',
      };
    }

    if (raw.stable !== true) {
      return {
        ok: false,
        text: scraped,
        error: `${target.label} response did not reach a stable completion state.`,
        wasStopped,
        continueClickCount,
        diagnostic: 'partial',
      }
    }

    recordLastResponses(getChatKeyForWindow(win) ?? target.id, scraped, scraped);
    void scrollChatWindowToBottom(win, target);
    return { ok: true, text: scraped, wasStopped, continueClickCount };
  } catch (error) {
    return { ok: false, error: `${target.label}: ${describe(error)}` };
  } finally {
    resetIdleStreak(target.id, IDLE_CONFIRMATION_THRESHOLD);
    markGenerationObserved(target.id, false);
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      void scrollChatWindowToBottom(win, target);
      win.webContents
        .executeJavaScript(
          'window.__AnythingButProPlanWebChatStatus = "idle";',
          true,
        )
        .catch(() => {});
    }
    setStatus(target.id, "idle");
  }
}

export async function sendToWebChat(
  targetId: WebChatTargetId,
  prompt: string,
  sendDelayMs: number = 1000,
  randomMinMs: number = 50,
  randomMaxMs: number = 150,
  signal?: AbortSignal,
  chatKey?: string,
): Promise<WebChatSendResult> {
  const target = getWebChatProfile(targetId);
  if (!target)
    return { ok: false, error: `Unknown web chat target: ${targetId}` };

  const key = chatKey ? resolveChatKey(chatKey) : previewChatKey(targetId);
  return getTargetQueue().run(targetId, async () => {
  lastPromptSentTimes.set(targetId, Date.now());
  markGenerationObserved(targetId, true);
  ensureStatusPoller();

  let win: BrowserWindow;
  try {
    win = await ensureWindow(key, target);
  } catch (error) {
    return {
      ok: false,
      error: `Could not open ${target.label}: ${describe(error)}`,
    };
  }

  // Show and focus the driven window so the user can watch the prompt land.
  // DOM injection (execCommand/paste) and Enter submission need a focused
  // document; a hidden window silently drops them.
  revealWindow(win, target);

  const maxRetries = 3;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const result = await deliverPrompt(win, target, prompt, sendDelayMs, randomMinMs, randomMaxMs, signal);

    // Login/captcha/manual-continue states need a human; retrying only burns time.
    if (result.needsIntervention) return result;

    const isTransientError =
      !result.ok &&
      typeof result.error === "string" &&
      /server is (?:temporarily unavailable|busy|too busy|overloaded)|the server is (?:busy|overloaded)|system is busy|服务器繁忙|服务繁忙|network error|failed to fetch|rate limit|too many requests|please try again/i.test(
        result.error,
      );

    const isTransientText =
      result.ok &&
      typeof result.text === "string" &&
      (/server is (?:temporarily unavailable|busy|too busy|overloaded)|the server is (?:busy|overloaded)|system is busy|服务器繁忙|服务繁忙|rate limit|too many requests/i.test(
        result.text.trim(),
      ) ||
        /^(?:error:?\s*)?(?:server|system|network|please try again)/i.test(
          result.text.trim(),
        )) &&
      result.text.trim().length < 500 &&
      !/<(?:tool_call|[|｜]{2}DSML[|｜]{2})/i.test(result.text);

    if (isTransientError || isTransientText) {
      if (attempt < maxRetries) {
        const backoffMs = (attempt + 1) * 5000;
        console.warn(
          `[web-chat] Transient error on ${target.label} (attempt ${attempt + 1}/${maxRetries + 1}). Retrying in ${backoffMs / 1000}s...`,
        );
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
        continue;
      } else {
        NotificationService.triggerIntervention({
          targetId,
          type: 'server_busy',
          title: `${target.label} Server Busy`,
          message: `${target.label} server is busy or overloaded after ${maxRetries} retry attempts. Human intervention required.`,
        });
        return {
          ok: false,
          error: `${target.label} server is busy or overloaded. Human intervention required.`,
        };
      }
    }

    return result;
  }

  return { ok: false, error: `${target.label}: Exceeded maximum retry attempts.` };
  }, signal);
}

export async function sendDocumentToWebChat(
  targetId: WebChatTargetId,
  prompt: string,
  documentPath: string,
): Promise<WebChatDocumentResult> {
  const target = getWebChatProfile(targetId);
  if (!target) {
    return {
      ok: false,
      attached: false,
      error: `Unknown web chat target: ${targetId}`,
    };
  }

  const key = previewChatKey(targetId);
  let win: BrowserWindow;
  try {
    win = await ensureWindow(key, target);
  } catch (error) {
    return {
      ok: false,
      attached: false,
      error: `Could not open ${target.label}: ${describe(error)}`,
    };
  }

  const attached = await attachFile(win, target, documentPath);
  if (attached) {
    const sawIndicator = await waitForUploadSettle(win, target);
    if (!sawIndicator) {
      await new Promise((resolve) => setTimeout(resolve, UPLOAD_GRACE_MS));
    }
  }

  const result = await deliverPrompt(win, target, prompt);
  return { ...result, attached };
}

export function cancelWebChat(chatKeyOrTarget?: string): void {
  const wanted = chatKeyOrTarget ? resolveChatKey(chatKeyOrTarget) : undefined;
  for (const [key, win] of getAllWindows()) {
    if (wanted && key !== wanted) continue;
    const targetId = getWindowTarget(key);
    if (!targetId || win.isDestroyed()) continue;
    resetIdleStreak(targetId, IDLE_CONFIRMATION_THRESHOLD);
    markGenerationObserved(targetId, false);
    setStatus(targetId, "idle");
    win.webContents
      .executeJavaScript(
        "window.__AnythingButProPlanWebChatAbort = true; window.__AnythingButProPlanWebChatStatus = 'idle';",
        true,
      )
      .catch(() => undefined);
  }
}

export async function clickContinueInWebChat(chatKeyOrTarget: string): Promise<boolean> {
  const win = getWindow(chatKeyOrTarget);
  const targetId = getWindowTarget(chatKeyOrTarget);
  if (!targetId) return false;
  const target = getWebChatProfile(targetId);
  if (!target) return false;
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return false;

  const script = `(() => {
    const isPaused = () => {
      ${target.getIsPausedScript()}
    };
    const btn = isPaused();
    if (!btn) return false;
    try {
      btn.scrollIntoView({ behavior: 'instant', block: 'nearest' });
      const opts = { bubbles: true, cancelable: true, view: window };
      btn.dispatchEvent(new PointerEvent('pointerdown', opts));
      btn.dispatchEvent(new MouseEvent('mousedown', opts));
      btn.dispatchEvent(new PointerEvent('pointerup', opts));
      btn.dispatchEvent(new MouseEvent('mouseup', opts));
      btn.dispatchEvent(new MouseEvent('click', opts));
      if (typeof btn.click === 'function') btn.click();
      window.__AnythingButProPlanWebChatStatus = 'working';
      return true;
    } catch {
      try {
        btn.click();
        window.__AnythingButProPlanWebChatStatus = 'working';
        return true;
      } catch {}
      return false;
    }
  })()`;

  try {
    const res = await win.webContents.executeJavaScript(script, true);
    if (res === true) {
      resetIdleStreak(targetId, 0);
      setStatus(targetId, 'working');
      return true;
    }
  } catch {}
  return false;
}
