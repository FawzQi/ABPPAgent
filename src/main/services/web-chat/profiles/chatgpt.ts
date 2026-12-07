import type { WebChatProfile } from './types'

/**
 * ChatGPT (chatgpt.com). Coordinate-click mode is primary for this provider:
 * the operator saves input/send/copy coordinates in Tools & Delays → Coordinates.
 * Selectors below are the fallback used only when no coordinates are saved yet.
 * ponytail: responseSelectors are best-guess; verify against live DOM.
 */
export const chatgptProfile: WebChatProfile = {
  id: 'chatgpt',
  label: 'ChatGPT',
  url: 'https://chatgpt.com/',
  loginUrlPattern: '/(?:auth|login|sign[_-]?in)(?:[/?#]|$)',
  // ChatGPT's send control only reacts to a real, trusted input event.
  // In-page synthetic clicks/Enter leave the prompt sitting in the composer,
  // so submission is delegated to a main-process Enter key.
  submitViaTrustedEnter: true,
  useCdpInjection: true,
  // ChatGPT's ProseMirror editor ignores both synthetic paste events and
  // programmatic Ctrl+V when the window is driven off-screen. The reliable
  // path is the coordinate pipeline: real mouse click on the input, real
  // paste, real click on send, real click on the per-turn Copy button, then
  // read the OS clipboard. Requires the operator to save input/send/copy
  // coordinates in Tools & Delays → Coordinates. Trusted-Enter stays on as
  // the fallback used only when no coordinates are saved yet.
  useCoordinateDelivery: true,
  inputSelectors: [
    'div#prompt-textarea.ProseMirror',
    'div#prompt-textarea[contenteditable="true"]',
    'div.ProseMirror[contenteditable="true"]',
    'textarea#prompt-textarea',
    'textarea[data-id="root"]',
    'form textarea',
  ],
  sendSelectors: [
    'button[data-testid="send-button"]:not([disabled])',
    'button[data-testid="send-button"]',
    'button[aria-label*="Send" i]:not([disabled])',
    'button[aria-label*="Send" i]',
    'button[aria-label*="发送" i]',
  ],
  responseSelectors: [
    '[data-message-author-role="assistant"] .markdown',
    '[data-message-author-role="assistant"] div[class*="markdown" i]',
    '[data-message-author-role="assistant"] .prose',
    '[data-message-author-role="assistant"]',
    'article[data-testid^="conversation-turn"] [data-message-author-role="assistant"]',
    'article[data-testid^="conversation-turn"]',
    'div.agent-turn .markdown',
    'div.markdown',
  ],
  stopSelectors: [
    'button[data-testid="stop-button"]',
    'button[aria-label*="Stop" i]',
    'button[aria-label*="Hentikan" i]',
    'button[aria-label*="停止" i]',
  ],
  copySelectors: [
    'button[data-testid="copy-turn-action-button"]',
    'button[data-testid*="copy" i]',
    'button[aria-label*="Copy" i]',
    'button[aria-label*="Salin" i]',
    'button[aria-label*="复制" i]',
    'button[title*="Copy" i]',
    'button[title*="Salin" i]',
  ],
  fileSelectors: ['input[type="file"]'],

  getInjectPromptScript: (promptVarName: string) => `
    input.focus();
    const tag = input.tagName.toLowerCase();
    if (tag === 'textarea' || tag === 'input') {
      const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(input, ${promptVarName});
      else input.value = ${promptVarName};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      // ProseMirror contenteditable. A synthetic 'paste' event carrying a
      // DataTransfer is handled natively by ProseMirror and, unlike
      // execCommand('insertText'), does not require the window to hold OS
      // focus. execCommand and direct textContent are fallbacks.
      input.focus();
      const readBack = () => (input.innerText || input.textContent || '');
      // Normalize whitespace so multi-paragraph prompts are still recognized.
      // ProseMirror splits pasted text into <p> blocks and innerText re-joins
      // them with \\n\\n, which defeats a naive substring check on the raw
      // prompt — that previously re-injected the same text via execCommand,
      // producing a doubled composer. Comparing visible character counts is
      // normalization-proof and catches a successful paste immediately.
      const normalize = (s) => (s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
      const promptLen = normalize(${promptVarName}).length;
      const hasContent = () => normalize(readBack()).length >= Math.max(1, Math.floor(promptLen * 0.5));
      const placeCaret = (collapseToEnd) => {
        try {
          const sel = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(input);
          if (collapseToEnd) range.collapse(false);
          sel.removeAllRanges();
          sel.addRange(range);
        } catch (e) {}
      };
      // Clear any leftover composer content first.
      try {
        placeCaret(false);
        if (readBack().length > 0) document.execCommand('delete', false);
      } catch (e) {}

      // 1) Synthetic paste — ProseMirror's own handler inserts clean text.
      try {
        const dt = new DataTransfer();
        dt.setData('text/plain', ${promptVarName});
        const pasteEvt = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
        input.dispatchEvent(pasteEvt);
      } catch (e) {}

      // 2) execCommand('insertText') only when paste did not land text.
      if (!hasContent()) {
        try {
          placeCaret(true);
          document.execCommand('insertText', false, ${promptVarName});
        } catch (e) {}
      }

      // 3) Direct textContent + synthetic input events, last resort.
      if (!hasContent()) {
        input.textContent = '';
        input.appendChild(document.createTextNode(${promptVarName}));
        placeCaret(true);
        try {
          input.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: ${promptVarName} }));
          input.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: ${promptVarName} }));
        } catch (e) {}
      }
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
  `,

  getSubmitScript: () => `
    const trySend = () => {
      const sendBtn = queryFirst(sendSels);
      const canClick = sendBtn && !sendBtn.disabled && sendBtn.classList &&
        !sendBtn.classList.contains('disabled') && sendBtn.getAttribute('aria-disabled') !== 'true';
      if (canClick) {
        try { sendBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); } catch {}
        try { sendBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); } catch {}
        try { sendBtn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); } catch {}
        try { sendBtn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true })); } catch {}
        sendBtn.click();
        return true;
      }
      if (sendBtn) {
        // Disabled button usually means the composer hasn't registered the text
        // yet; a trusted Enter is the fallback ChatGPT listens for.
        const fire = (type) => input.dispatchEvent(new KeyboardEvent(type, {
          key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true,
        }));
        fire('keydown'); fire('keypress'); fire('keyup');
        return true;
      }
      return false;
    };
    if (!trySend()) {
      // Last resort: let any consumer polling loop re-invoke via the input.
      const fire = (type) => input.dispatchEvent(new KeyboardEvent(type, {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true,
      }));
      fire('keydown'); fire('keypress'); fire('keyup');
    }
  `,

  getIsGeneratingScript: () => `
    for (const s of stopSels) {
      try {
        const el = document.querySelector(s);
        if (el && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.offsetParent !== null)) return true;
      } catch {}
    }
    const streaming = document.querySelector('.result-streaming, [data-is-streaming="true"], article.result-thinking');
    if (streaming && (streaming.offsetWidth > 0 || streaming.offsetHeight > 0 || streaming.offsetParent !== null)) return true;

    // Specifically check the composer stop/send button — never composer-speech-button
    // (whose voice waveform SVG contains <rect> elements when ChatGPT is idle).
    const stopBtn = document.querySelector(
      'button[data-testid="stop-button"], form button[aria-label*="stop" i], form button[aria-label*="hentikan" i]'
    );
    if (stopBtn && (stopBtn.offsetWidth > 0 || stopBtn.offsetHeight > 0 || stopBtn.offsetParent !== null)) {
      return true;
    }
    const sendBtn = document.querySelector('button[data-testid="send-button"]');
    if (sendBtn && (sendBtn.offsetWidth > 0 || sendBtn.offsetHeight > 0 || sendBtn.offsetParent !== null)) {
      if (/stop|hentikan|停止/i.test(sendBtn.getAttribute('aria-label') || '')) {
        return true;
      }
      const rect = sendBtn.querySelector('svg rect');
      if (rect) {
        const w = parseFloat(rect.getAttribute('width') || '0');
        const h = parseFloat(rect.getAttribute('height') || '0');
        if (w >= 4 && h >= 4) return true;
      }
    }
    return false;
  `,

  getIsPausedScript: () => `
    const btns = document.querySelectorAll('button, [role="button"]');
    for (const b of btns) {
      if (b.offsetParent === null) continue;
      if (b.disabled || b.getAttribute('aria-disabled') === 'true') continue;
      const label = ((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '') + ' ' + (b.textContent || '')).trim().toLowerCase();
      if (/\\b(continue generating|continue|resume|继续生成|继续)\\b/i.test(label)) return b;
    }
    return null;
  `,

  getHasStoppedSignScript: () => `
    const chips = document.querySelectorAll('[data-testid*="stop" i], [class*="stopped" i]');
    for (const el of chips) {
      if (el.offsetParent === null) continue;
      // Skip anything that is really a progress/thinking indicator.
      if (el.querySelector('svg[class*="spin" i], [aria-busy="true"], .animate-spin')) continue;
      const text = (el.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!text || text.length > 40) continue;
      if (/thinking|reasoning|generating|processing|思考中|正在/i.test(text)) continue;
      if (/^[⨂ⓧ✕×\\s]*stopped[.!…\\s]*$/i.test(text) || /^[⨂ⓧ✕×\\s]*已停止[。！…\\s]*$/.test(text)) {
        return true;
      }
    }
    return false;
  `,

  getIsBusyScript: () => `
    const els = document.querySelectorAll(
      '[data-message-author-role="assistant"] .animate-spin, [data-message-author-role="assistant"] svg[class*="spin" i], [data-message-author-role="assistant"] [role="progressbar"], [data-message-author-role="assistant"] [aria-busy="true"], .result-streaming, [data-is-streaming="true"]'
    );
    for (const el of els) {
      if (el.offsetWidth > 0 || el.offsetHeight > 0 || el.offsetParent !== null) {
        if (el.closest('nav, aside, header, [role="navigation"], [class*="sidebar" i], [class*="history" i], [class*="chat-list" i], form, [class*="composer" i]')) continue;
        return true;
      }
    }
    return false;
  `,

  getIsErrorScript: () => `
    const BUSY = /server is (?:busy|overloaded|temporarily unavailable)|too many requests|rate limit|network error|failed to fetch|请稍后重试|服务器繁忙|服务繁忙/i;
    const CHALLENGE = /captcha|turnstile|verify (?:you are )?human|human verification|security check|challenge|请完成验证|人机验证|安全验证/i;
    const els = document.querySelectorAll('[role="alert"], [class*="error" i], [class*="captcha" i], [data-testid*="error" i]');
    for (const el of els) {
      if (el.offsetParent !== null) {
        const text = (el.textContent || '').trim();
        if ((BUSY.test(text) || CHALLENGE.test(text)) && text.length < 500) return text;
      }
    }
    // Some ChatGPT errors surface inline as an assistant "message" rather
    // than as an alert container. Match on the last assistant node only.
    const respNodes = document.querySelectorAll('[data-message-author-role="assistant"]');
    if (respNodes && respNodes.length > 0) {
      const last = respNodes[respNodes.length - 1];
      if (last && last.offsetParent !== null) {
        const text = (last.textContent || '').trim();
        if (text.length < 500 && (BUSY.test(text) || CHALLENGE.test(text))) return text;
      }
    }
    return null;
  `,

  getCleanResponseScript: () => `
    clone.querySelectorAll(
      '[data-testid*="copy" i], [data-testid*="action" i], [class*="toolbar" i], [class*="audio" i], [class*="feedback" i]'
    ).forEach(el => {
      if (el.closest('pre, code')) return;
      el.remove();
    });
    // Strip chain-of-thought / reasoning panels (o1/o3 "Thought for Xs",
    // and any future reasoning container) so only the final answer remains.
    clone.querySelectorAll(
      '[data-testid*="reasoning" i], [data-testid*="thought" i], .reasoning-content, [class*="thought" i]'
    ).forEach(el => {
      if (el.closest('pre, code')) return;
      el.remove();
    });
  `,
}
