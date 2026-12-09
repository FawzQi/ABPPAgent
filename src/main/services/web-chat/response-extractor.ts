import { BrowserWindow, clipboard } from "electron";
import type { WebChatSendResult, WebChatTargetId } from "@shared/types";
import { getWebChatProfile, type WebChatProfile } from "./profiles";
import {
  getWindow,
  getWindowTarget,
  resolveChatKey,
  scrollChatWindowToBottom,
  onWindowClosed,
} from "./window-manager";
import {
  notifyResponsePush,
  setOnGenerationComplete,
} from "./status-tracker";
import { getClickTarget, copyFromAt } from "./click-targets";

export const CLIPBOARD_SETTLE_MS = 1500;
export const FOCUS_SETTLE_MS = 400;

const lastCopiedResponses = new Map<string, string>();
const lastScrapedResponses = new Map<string, string>();
const extractingTargets = new Set<string>();

export function recordLastResponses(
  chatKeyOrTarget: string,
  scraped: string,
  copied: string,
): void {
  const key = resolveChatKey(chatKeyOrTarget);
  lastScrapedResponses.set(key, scraped);
  lastCopiedResponses.set(key, copied);
}

export function cleanTargetResponses(chatKeyOrTarget: string): void {
  const key = resolveChatKey(chatKeyOrTarget);
  lastCopiedResponses.delete(key);
  lastScrapedResponses.delete(key);
  extractingTargets.delete(key);
}

export function resetResponsesCache(): void {
  lastCopiedResponses.clear();
  lastScrapedResponses.clear();
  extractingTargets.clear();
}

onWindowClosed((chatKey) => {
  cleanTargetResponses(chatKey);
});

/**
 * In-page HTML-to-Markdown serializer executed inside the chat webview.
 * Walks the rendered response DOM, removes UI artifacts and provider-specific
 * blocks (via profile.getCleanResponseScript()), and outputs formatted Markdown.
 */
export function buildCleanAssistantTextFunction(profile: WebChatProfile): string {
  return `
  const UI_LABEL = /^(copy|download|edit|share|retry|regenerate|model|think|thought|reasoning|复制|下载|编辑|分享|重试)$/i;
  const BLOCK_TAGS = new Set([
    'p','div','section','article','header','footer','main','aside','nav',
    'h1','h2','h3','h4','h5','h6','li','ul','ol','blockquote','table','thead','tbody','tr','hr','figure','figcaption','dl','dt','dd'
  ]);
  const BACKTICK = '\\x60';

  const cleanAssistantText = (node) => {
    try {
      const clone = node.cloneNode(true);
      clone
        .querySelectorAll(
          'button, [role="button"], [aria-label*="Copy" i], [aria-label*="Download" i], ' +
          '[class*="header" i], [class*="toolbar" i], [class*="code-header" i], [class*="code_header" i]'
        )
        .forEach((el) => {
          if (
            el.tagName?.toLowerCase() === 'button' ||
            el.getAttribute('role') === 'button' ||
            el.querySelector('button, [role="button"]') ||
            el.closest('pre') ||
            el.closest('[class*="code-block" i], [class*="codeblock" i]') ||
            el.nextElementSibling?.tagName?.toLowerCase() === 'pre' ||
            /code-header|code_header|code-toolbar/i.test(el.className || '')
          ) {
            el.remove();
          }
        });

      // Provider-specific DOM cleaning
      ${profile.getCleanResponseScript()}

      const out = [];
      const walk = (n) => {
        if (!n) return;
        if (n.nodeType === 3) {
          const v = n.nodeValue || '';
          if (v.length > 0) out.push(v);
          return;
        }
        if (n.nodeType !== 1) return;
        const tag = n.tagName ? n.tagName.toLowerCase() : '';
        if (tag === 'script' || tag === 'style' || tag === 'noscript') return;
        if (tag === 'br') { out.push('\\n'); return; }

        if (/^h[1-6]$/.test(tag)) {
          const level = parseInt(tag[1], 10);
          const prefix = '#'.repeat(level) + ' ';
          out.push('\\n\\n' + prefix);
          const kids = n.childNodes || [];
          for (let i = 0; i < kids.length; i++) walk(kids[i]);
          out.push('\\n\\n');
          return;
        }

        if (tag === 'li') {
          out.push('\\n- ');
          const kids = n.childNodes || [];
          for (let i = 0; i < kids.length; i++) walk(kids[i]);
          out.push('\\n');
          return;
        }

        if (tag === 'strong' || tag === 'b') {
          out.push('**');
          const kids = n.childNodes || [];
          for (let i = 0; i < kids.length; i++) walk(kids[i]);
          out.push('**');
          return;
        }

        if (tag === 'em' || tag === 'i') {
          out.push('*');
          const kids = n.childNodes || [];
          for (let i = 0; i < kids.length; i++) walk(kids[i]);
          out.push('*');
          return;
        }

        if (tag === 'pre') {
          const codeEl = n.querySelector('code');
          const codeText = ((codeEl || n).textContent || '').replace(/\\n+$/, '');
          let lang = '';
          if (codeEl) {
            const cls = typeof codeEl.className === 'string' ? codeEl.className : '';
            const m = cls.match(/language-([a-z0-9+#._-]+)/i);
            if (m) lang = m[1];
          }
          if (!lang) {
            const dataLang = n.getAttribute && n.getAttribute('data-language');
            if (dataLang) lang = dataLang;
          }
          const backtickRuns = codeText.match(/\\x60+/g);
          const maxRun = backtickRuns ? Math.max(...backtickRuns.map((s) => s.length)) : 0;
          const fence = BACKTICK.repeat(Math.max(3, maxRun + 1));
          out.push('\\n\\n' + fence + lang + '\\n' + codeText + '\\n' + fence + '\\n');
          return;
        }

        if (tag === 'code') {
          out.push(BACKTICK + (n.textContent || '') + BACKTICK);
          return;
        }

        const isBlock = BLOCK_TAGS.has(tag);
        if (isBlock) out.push('\\n');
        const kids = n.childNodes || [];
        for (let i = 0; i < kids.length; i++) walk(kids[i]);
        if (isBlock) out.push('\\n');
      };

      walk(clone);
      const raw = out
        .join('')
        .replace(/[ \\t]+$/gm, '')
        .replace(/\\n{3,}/g, '\\n\\n')
        .trim();
      const lines = raw.split('\\n');
      const kept = [];
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.length < 30 && UI_LABEL.test(trimmed)) continue;
        kept.push(line);
      }
      while (
        kept.length > 1 &&
        /^(server is (?:temporarily unavailable|busy|too busy|overloaded)|the server is (?:busy|overloaded)|system is busy|服务器繁忙[，。]?|服务繁忙[，。]?|too many requests\\.?|please try again( later)?\\.?)$/i.test(
          kept[0].trim(),
        )
      ) {
        kept.shift();
      }
      return kept.join('\\n').trim();
    } catch {
      return (node.innerText || '').trim();
    }
  };
`;
}

export function buildCollectCopyCandidatesScript(target: WebChatProfile): string {
  return `(() => {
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
    } catch {}

    // 1. Hook navigator.clipboard.writeText and DataTransfer.prototype.setData so we can capture
    // the markdown string directly in memory even if Chromium denies OS clipboard write due to focus.
    window.__AnythingButProPlanCapturedCopy = null;
    if (!window.__AnythingButProPlanClipboardHooked) {
      window.__AnythingButProPlanClipboardHooked = true;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          const origWrite = navigator.clipboard.writeText.bind(navigator.clipboard);
          navigator.clipboard.writeText = async function(text) {
            window.__AnythingButProPlanCapturedCopy = text;
            try {
              return await origWrite(text);
            } catch (err) {
              // Ignore focus errors - text is already captured!
            }
          };
        }
      } catch (e) {}

      try {
        if (typeof DataTransfer !== 'undefined' && DataTransfer.prototype.setData) {
          const origSetData = DataTransfer.prototype.setData;
          DataTransfer.prototype.setData = function(format, data) {
            if (typeof data === 'string' && /text/i.test(format)) {
              window.__AnythingButProPlanCapturedCopy = data;
            }
            return origSetData.apply(this, arguments);
          };
        }
      } catch (e) {}

      document.addEventListener('copy', (e) => {
        try {
          if (e.clipboardData) {
            const origSet = e.clipboardData.setData.bind(e.clipboardData);
            e.clipboardData.setData = function(format, data) {
              if (typeof data === 'string' && /text/i.test(format)) {
                window.__AnythingButProPlanCapturedCopy = data;
              }
              return origSet(format, data);
            };
            const data = e.clipboardData.getData('text/plain');
            if (data) window.__AnythingButProPlanCapturedCopy = data;
          }
        } catch {}
      }, true);
    }

    const queryAll = (sels) => {
      const out = [];
      for (const s of sels) {
        try { document.querySelectorAll(s).forEach((el) => out.push(el)); } catch {}
      }
      return out;
    };

    const isVisible = (el) => {
      if (!el) return false;
      return !!(el.offsetWidth || el.offsetHeight || (el.getClientRects && el.getClientRects().length > 0));
    };

    const isForbidden = (el) => {
      if (!el) return true;
      if (el.closest('form, div[class*="input" i], textarea, [class*="composer" i], [class*="chat-input" i], #chat-input, [data-message-author-role="user"], [class*="user-message" i], [class*="user_message" i], [class*="user-message-footer" i], [data-aes-exp*="Request" i]')) return true;
      const label = (el.getAttribute('aria-label') || '').trim();
      const title = (el.getAttribute('title') || '').trim();
      const text = (el.textContent || '').trim();
      const cls = (typeof el.className === 'string' ? el.className : '').trim();
      const combined = (label + ' ' + title + ' ' + text + ' ' + cls).toLowerCase();
      return /regenerat|retry|edit|share|like|dislike|thumb|report|delete|send|submit|重新生成|重试|编辑|分享|点赞|点踩|删除|发送/i.test(combined);
    };

    const respSels = ${JSON.stringify(target.responseSelectors)};
    let latestNode = null;
    for (const sel of respSels) {
      try {
        const nodes = document.querySelectorAll(sel);
        if (nodes && nodes.length > 0) {
          latestNode = nodes[nodes.length - 1];
          break;
        }
      } catch {}
    }

    if (!latestNode) {
      window.__AnythingButProPlanCopyCandidates = [];
      return 0;
    }

    const latestTurnContainer =
      latestNode.closest('article, [data-message-role="assistant"], [data-message-author-role="assistant"], .chat-response-message, .chat-assistant, [class*="turn" i], [class*="item-assistant" i]') ||
      latestNode.parentElement ||
      latestNode;

    const copySels = ${JSON.stringify(
      target.copySelectors ?? [
        'button[aria-label*="Copy" i]',
        'div[role="button"][aria-label*="Copy" i]',
      ],
    )};

    // Search roots: strictly inside latestTurnContainer and its immediate sibling/toolbar
    const searchRoots = [latestTurnContainer];
    if (latestTurnContainer.nextElementSibling) {
      searchRoots.push(latestTurnContainer.nextElementSibling);
    }
    if (latestTurnContainer.parentElement) {
      const parentToolbar = latestTurnContainer.parentElement.querySelector('[class*="action" i], [class*="footer" i], [class*="toolbar" i]');
      if (parentToolbar && !searchRoots.includes(parentToolbar)) {
        searchRoots.push(parentToolbar);
      }
    }

    const seen = new Set();
    const candidates = [];

    // First: query target-configured copy selectors within search roots
    for (const root of searchRoots) {
      for (const sel of copySels) {
        try {
          root.querySelectorAll(sel).forEach((el) => {
            if (!el || seen.has(el) || !isVisible(el) || isForbidden(el)) return;
            seen.add(el);
            candidates.push(el);
          });
        } catch {}
      }
    }

    // Second: scan buttons for copy / 复制 keywords within search roots
    for (const root of searchRoots) {
      try {
        const btns = root.querySelectorAll('button, [role="button"], .ds-icon-button, div.icon-button, div.simple-button, [class*="simple-button" i], [class*="copy-button" i], [data-testid*="copy" i]');
        for (const b of btns) {
          if (!b || seen.has(b) || !isVisible(b) || isForbidden(b)) continue;
          const label = (b.getAttribute('aria-label') || '').trim();
          const title = (b.getAttribute('title') || '').trim();
          const text = (b.textContent || '').trim();
          const cls = (typeof b.className === 'string' ? b.className : '').trim();
          const combined = (label + ' ' + title + ' ' + text + ' ' + cls).toLowerCase();

          let isMatch = combined.includes('copy') || combined.includes('复制') || combined.includes('拷贝');
          if (!isMatch) {
            const svgs = b.querySelectorAll('svg');
            for (const s of svgs) {
              const sUse = s.querySelector('use');
              const useHref = sUse ? (sUse.getAttribute('href') || sUse.getAttribute('xlink:href') || '') : '';
              const sCls = typeof s.className === 'string' ? s.className : (s.className?.baseVal || '');
              const sLabel = ((s.getAttribute('aria-label') || '') + ' ' + (s.getAttribute('name') || '') + ' ' + useHref + ' ' + sCls).toLowerCase();
              if (sLabel.includes('copy') || sLabel.includes('复制') || sLabel.includes('拷贝')) {
                isMatch = true;
                break;
              }
            }
          }

          if (isMatch) {
            seen.add(b);
            candidates.push(b);
          }
        }
      } catch {}
    }

    // Fallback: If no candidate was found inside searchRoots, scan document buttons that appear at or after latestNode
    if (candidates.length === 0) {
      const allButtons = document.querySelectorAll(
        'button, [role="button"], .ds-icon-button, div.icon-button, div.simple-button, [class*="simple-button" i], [class*="copy-button" i], [data-testid*="copy" i]'
      );
      for (const b of allButtons) {
        if (!b || seen.has(b) || !isVisible(b) || isForbidden(b)) continue;
        const pos = b.compareDocumentPosition(latestNode);
        if (pos & Node.DOCUMENT_POSITION_FOLLOWING) {
          continue;
        }

        const label = (b.getAttribute('aria-label') || '').trim();
        const title = (b.getAttribute('title') || '').trim();
        const text = (b.textContent || '').trim();
        const cls = (typeof b.className === 'string' ? b.className : '').trim();
        const combined = (label + ' ' + title + ' ' + text + ' ' + cls).toLowerCase();

        let isMatch = combined.includes('copy') || combined.includes('复制') || combined.includes('拷贝');
        if (!isMatch) {
          const svgs = b.querySelectorAll('svg');
          for (const s of svgs) {
            const sUse = s.querySelector('use');
            const useHref = sUse ? (sUse.getAttribute('href') || sUse.getAttribute('xlink:href') || '') : '';
            const sCls = typeof s.className === 'string' ? s.className : (s.className?.baseVal || '');
            const sLabel = ((s.getAttribute('aria-label') || '') + ' ' + (s.getAttribute('name') || '') + ' ' + useHref + ' ' + sCls).toLowerCase();
            if (sLabel.includes('copy') || sLabel.includes('复制') || sLabel.includes('拷贝')) {
              isMatch = true;
              break;
            }
          }
        }

        if (isMatch) {
          seen.add(b);
          candidates.push(b);
        }
      }
    }

    const isCodeBlockControl = (el) => {
      if (!el) return true;
      if (typeof el.className === 'string' && /copy-code|code-copy/i.test(el.className)) return true;
      if (el.closest('pre, code, [class*="code-block" i], [class*="codeblock" i], [class*="highlight" i], [class*="code-header" i], [class*="code-toolbar" i], [class*="code_header" i], [class*="code-box" i], [class*="codebox" i]')) {
        return true;
      }
      let p = el.parentElement;
      let d = 0;
      while (p && d < 4) {
        const pTag = p.tagName ? p.tagName.toLowerCase() : '';
        if (pTag === 'pre' || pTag === 'code') return true;
        const pCls = (typeof p.className === 'string' ? p.className : '').toLowerCase();
        if (pCls.includes('code') || pCls.includes('highlight') || pCls.includes('syntax') || pCls.includes('snippet')) {
          if (p.querySelector && p.querySelector('pre, code')) return true;
        }
        p = p.parentElement;
        d++;
      }
      const label = ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '') + ' ' + (el.textContent || '')).toLowerCase();
      if (/\\b(code|snippet)\\b|代码|代码块/.test(label)) {
        return true;
      }
      const testid = ((el.getAttribute('data-testid') || '') + ' ' + (el.getAttribute('data-code') || '')).toLowerCase();
      if (/code/.test(testid)) {
        return true;
      }
      return false;
    };

    const outerPool = candidates.filter((el) => !isCodeBlockControl(el));
    outerPool.sort((a, b) => {
      if (a === b) return 0;
      const pos = a.compareDocumentPosition(b);
      if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
      return 0;
    });
    const final = outerPool;

    window.__AnythingButProPlanCopyCandidates = final;
    return final.length;
  })()`;
}

export async function collectCopyCandidates(
  win: BrowserWindow,
  target: WebChatProfile,
): Promise<number> {
  try {
    const count = (await win.webContents.executeJavaScript(
      buildCollectCopyCandidatesScript(target),
      true,
    )) as number | undefined;
    return typeof count === "number" ? count : 0;
  } catch {
    return 0;
  }
}

export async function clickCopyCandidate(
  win: BrowserWindow,
  index: number,
): Promise<{ clicked: boolean; capturedText: string | null }> {
  try {
    const res = (await win.webContents.executeJavaScript(
      `(() => {
        window.__AnythingButProPlanCapturedCopy = null;
        const el = (window.__AnythingButProPlanCopyCandidates || [])[${index}];
        if (!el) return { clicked: false, capturedText: null };
        if (el.closest('form, div[class*="input" i], textarea, [class*="composer" i], [class*="chat-input" i], #chat-input, [data-message-author-role="user"], [class*="user-message" i], [class*="user_message" i]')) {
          return { clicked: false, capturedText: null };
        }
        const label = ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '') + ' ' + (el.textContent || '') + ' ' + (el.className || '')).toLowerCase();
        if (/regenerat|retry|edit|share|like|dislike|thumb|report|delete|send|submit|重新生成|重试|编辑|分享|删除|发送/i.test(label)) {
          return { clicked: false, capturedText: null };
        }
        try {
          const turn = el.closest('article, [data-testid*="conversation-turn"], div.agent-turn, [data-message-author-role="assistant"], .chat-response-message, .chat-assistant, .chat-content-item-assistant');
          if (turn) {
            try { turn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true })); } catch {}
            try { turn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); } catch {}
          }

          const origPointerEvents = el.style.pointerEvents;
          el.style.pointerEvents = 'auto';

          try { el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); } catch {}
          try { el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); } catch {}
          try { el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); } catch {}
          try { el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true })); } catch {}
          el.click();

          if (origPointerEvents) el.style.pointerEvents = origPointerEvents;
          else el.style.removeProperty('pointer-events');

          return { clicked: true, capturedText: window.__AnythingButProPlanCapturedCopy };
        } catch {
          return { clicked: false, capturedText: null };
        }
      })()`,
      true,
    )) as { clicked?: boolean; capturedText?: string | null } | undefined;

    return {
      clicked: res?.clicked === true,
      capturedText: typeof res?.capturedText === "string" ? res.capturedText : null,
    };
  } catch {
    return { clicked: false, capturedText: null };
  }
}

export function matchesScrapedBaseline(
  candidateText: string,
  baseline?: string | null,
): boolean {
  if (!baseline || baseline.trim().length === 0) return true;
  if (!candidateText || candidateText.trim().length === 0) return false;
  if (baseline.trim().length < 30) return true;
  const normBase = baseline.replace(/[\s#*`_~>\-[\]()]/g, "").toLowerCase();
  const normCand = candidateText.replace(/[\s#*`_~>\-[\]()]/g, "").toLowerCase();
  if (normBase.length < 30 || normCand.length < 30) return true;
  const startAnchor = normBase.slice(0, 30);
  const endAnchor = normBase.slice(-30);
  return (
    normCand.includes(startAnchor) ||
    normCand.includes(endAnchor) ||
    normBase.includes(normCand.slice(0, 30))
  );
}

export async function readReplyViaCopy(
  win: BrowserWindow,
  target: WebChatProfile,
  scrapedBaseline?: string | null,
): Promise<string | null> {
  const count = await collectCopyCandidates(win, target);
  if (count === 0) return null;

  const sentinel = `__AnythingButProPlan_${Date.now()}__`;
  const previousClipboard = await clipboard.readText().catch(() => "");
  const maxTries = Math.min(count, 8);
  let best = "";
  let sawAnyCopy = false;

  try {
    for (let i = count - 1; i >= count - maxTries; i--) {
      await clipboard.writeText(sentinel);
      const { clicked, capturedText } = await clickCopyCandidate(win, i);
      if (!clicked) continue;

      await new Promise((resolve) => setTimeout(resolve, CLIPBOARD_SETTLE_MS));

      let candidateText = capturedText;
      if (!candidateText) {
        try {
          const polled = (await win.webContents.executeJavaScript(
            "window.__AnythingButProPlanCapturedCopy",
            true,
          )) as string | null | undefined;
          if (typeof polled === "string" && polled.length > 0) {
            candidateText = polled;
          }
        } catch {}
      }

      const textFromClipboard = await clipboard.readText();
      if (textFromClipboard && textFromClipboard !== sentinel) {
        if (!candidateText || textFromClipboard.length > candidateText.length) {
          candidateText = textFromClipboard;
        }
      }

      if (!candidateText || candidateText === sentinel) continue;
      if (!matchesScrapedBaseline(candidateText, scrapedBaseline)) continue;
      sawAnyCopy = true;

      if (candidateText.length > best.length) {
        best = candidateText;
      }

      const hasKeySections =
        !scrapedBaseline ||
        ((!scrapedBaseline.includes("===Explanation===") || candidateText.includes("===Explanation===")) &&
         (!scrapedBaseline.includes("===Files===") || candidateText.includes("===Files===")) &&
         (!scrapedBaseline.includes("===Debug===") || candidateText.includes("===Debug===")));
      const isAdequateLength =
        !scrapedBaseline || candidateText.length >= scrapedBaseline.length * 0.75;

      if (hasKeySections && isAdequateLength && candidateText.length >= 10) {
        best = candidateText;
        break;
      }
    }

    if (!sawAnyCopy && !win.isDestroyed()) {
      try {
        for (let i = count - 1; i >= count - Math.min(count, 3); i--) {
          await clipboard.writeText(sentinel);
          const { clicked, capturedText } = await clickCopyCandidate(win, i);
          if (!clicked) continue;
          await new Promise((resolve) => setTimeout(resolve, CLIPBOARD_SETTLE_MS));

          let candidateText = capturedText;
          if (!candidateText) {
            try {
              const polled = (await win.webContents.executeJavaScript(
                "window.__AnythingButProPlanCapturedCopy",
                true,
              )) as string | null | undefined;
              if (typeof polled === "string" && polled.length > 0) {
                candidateText = polled;
              }
            } catch {}
          }
          const textFromClipboard = await clipboard.readText();
          if (textFromClipboard && textFromClipboard !== sentinel) {
            if (!candidateText || textFromClipboard.length > candidateText.length) {
              candidateText = textFromClipboard;
            }
          }
          if (
            candidateText &&
            candidateText !== sentinel &&
            matchesScrapedBaseline(candidateText, scrapedBaseline) &&
            candidateText.length > best.length
          ) {
            best = candidateText;
            break;
          }
        }
      } catch {}
    }

    if (best.length > 0 && scrapedBaseline && scrapedBaseline.trim().length > 0) {
      const scrapedLen = scrapedBaseline.trim().length;
      const missingExplanation =
        scrapedBaseline.includes("===Explanation===") && !best.includes("===Explanation===");
      const missingFiles =
        scrapedBaseline.includes("===Files===") && !best.includes("===Files===");
      const tooShort = best.length < scrapedLen * 0.7;
      const matchesContent = matchesScrapedBaseline(best, scrapedBaseline);

      if (missingExplanation || missingFiles || tooShort || !matchesContent) {
        best = "";
      }
    }

    return best.length > 0 ? best : null;
  } finally {
    // Non-intrusive safety guardrail: always restore the host user's original clipboard
    try {
      await clipboard.writeText(previousClipboard);
    } catch {}
  }
}

export function buildScrapeLatestAssistantResponseScript(target: WebChatProfile): string {
  return `(() => {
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

    const list = Array.isArray(respSels) ? respSels : [respSels];
    for (const sel of list) {
      const nodes = queryTopLevelTurns([sel]);
      for (let i = nodes.length - 1; i >= 0; i--) {
        const cleaned = cleanAssistantText(nodes[i]);
        if (cleaned && cleaned.trim().length > 0) return cleaned;
      }
    }
    return '';
  })()`;
}

export async function scrapeLatestAssistantResponse(
  win: BrowserWindow,
  target: WebChatProfile,
): Promise<string | null> {
  try {
    const text = (await win.webContents.executeJavaScript(
      buildScrapeLatestAssistantResponseScript(target),
      true,
    )) as string | undefined;
    return typeof text === "string" && text.trim().length > 0 ? text : null;
  } catch {
    return null;
  }
}

export async function extractLatestAssistantResponse(
  win: BrowserWindow,
  target: WebChatProfile,
): Promise<string | null> {
  await scrollChatWindowToBottom(win, target);

  // Respect per-profile coordinate flag: providers that drive via mouse
  // coordinates (e.g. ChatGPT ProseMirror) also want their saved copy button
  // clicked instead of falling back to DOM scraping.
  const USE_COORDINATE_SCRAPE = target.useCoordinateDelivery === true;
  if (USE_COORDINATE_SCRAPE) {
    const copyTarget = getClickTarget(target.id, 'copy');
    if (copyTarget) {
      const fromCoord = await copyFromAt(win, copyTarget);
      if (fromCoord && fromCoord.trim().length > 0) return fromCoord.trim();
      // Fall through to DOM scrape + copy button when saved coordinates miss
      // (e.g. after resizing or docking the web chat view).
    }
  }

  const previousClipboard = await clipboard.readText();
  const scraped = await scrapeLatestAssistantResponse(win, target);

  let text = await readReplyViaCopy(win, target, scraped);

  if (!text) {
    try {
      await clipboard.writeText(previousClipboard);
    } catch {}
    text = scraped;
  }
  return text && text.trim().length > 0 ? text : null;
}

export async function autoCopyLatestResponse(
  chatKeyOrTarget: string,
): Promise<string | null> {
  const key = resolveChatKey(chatKeyOrTarget);
  const targetId =
    getWindowTarget(key) ?? (chatKeyOrTarget as WebChatTargetId);
  if (!targetId) return null;
  if (extractingTargets.has(key)) return null;
  extractingTargets.add(key);

  try {
    const win = getWindow(key);
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return null;

    const targetObj = getWebChatProfile(targetId);
    if (!targetObj) return null;

    await new Promise((resolve) => setTimeout(resolve, 500));
    if (win.isDestroyed() || win.webContents.isDestroyed()) return null;

    const scraped = await scrapeLatestAssistantResponse(win, targetObj);
    if (!scraped || scraped.trim().length === 0) return null;

    const prevCopied = lastCopiedResponses.get(key);
    const prevScraped = lastScrapedResponses.get(key);
    if (scraped === prevScraped || (prevCopied && matchesScrapedBaseline(prevCopied, scraped))) {
      return null;
    }
    lastScrapedResponses.set(key, scraped);

    await scrollChatWindowToBottom(win, targetObj);
    let text = await readReplyViaCopy(win, targetObj, scraped);
    if (!text || text.trim().length === 0) {
      text = scraped;
    }

    if (lastCopiedResponses.get(key) === text) return null;
    lastCopiedResponses.set(key, text);

    try {
      clipboard.writeText(text);
    } catch {}

    notifyResponsePush({ target: targetId, text });
    return text;
  } catch {
    return null;
  } finally {
    extractingTargets.delete(key);
  }
}

setOnGenerationComplete((targetId) => {
  void autoCopyLatestResponse(targetId);
});

export async function scrapeWebChatResponse(
  chatKeyOrTarget: string,
): Promise<WebChatSendResult> {
  const key = resolveChatKey(chatKeyOrTarget);
  const targetId =
    getWindowTarget(key) ?? (chatKeyOrTarget as WebChatTargetId);
  const win = getWindow(key);
  const targetObj = targetId ? getWebChatProfile(targetId) : undefined;
  if (!win || win.isDestroyed() || win.webContents.isDestroyed() || !targetObj) {
    return {
      ok: false,
      error: `No open web chat window for ${targetObj?.label ?? chatKeyOrTarget}.`,
    };
  }

  const text = await extractLatestAssistantResponse(win, targetObj);
  const trimmed = text ? text.trim() : "";
  if (!text || !trimmed) {
    return {
      ok: false,
      error: `No response found in ${targetObj.label}.`,
    };
  }

  if (/^<!doctype\s+html/i.test(trimmed) || /<html[\s>]/i.test(trimmed)) {
    return {
      ok: false,
      error: `${targetObj.label} displayed an HTML challenge/login page. Please check the chat window to solve it.`,
    };
  }

  lastScrapedResponses.set(key, text);
  lastCopiedResponses.set(key, text);
  try {
    await clipboard.writeText(text);
  } catch {}

  return {
    ok: true,
    text,
  };
}
