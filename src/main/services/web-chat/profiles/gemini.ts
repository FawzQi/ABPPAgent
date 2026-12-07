import type { WebChatProfile } from './types'

/**
 * Google Gemini (gemini.google.com). Coordinate-click mode is primary for this
 * provider: the operator saves input/send/copy coordinates in
 * Tools & Delays → Coordinates. Selectors below are the fallback used only
 * when no coordinates are saved yet.
 * ponytail: responseSelectors are best-guess; verify against live DOM.
 */
export const geminiProfile: WebChatProfile = {
  id: 'gemini',
  label: 'Gemini',
  url: 'https://gemini.google.com/app',
  loginUrlPattern: '/(?:accounts\\.google|ServiceLogin|signin|auth)(?:[/?#]|$)',
  submitViaTrustedEnter: true,
  useCdpInjection: true,
  inputSelectors: [
    'div.ql-editor.textarea[contenteditable="true"]',
    'rich-textarea div[contenteditable="true"]',
    'div[contenteditable="true"][role="textbox"]',
    'div[contenteditable="true"]',
    'textarea',
  ],
  sendSelectors: [
    'button.send-button:not([disabled])',
    'button.send-button',
    'button[aria-label*="Send" i]:not([disabled])',
    'button[aria-label*="Send" i]',
    'button[aria-label*="发送" i]',
    'button[mattooltip*="Send" i]',
  ],
  responseSelectors: [
    'model-response message-content .markdown',
    'model-response message-content',
    'model-response .markdown',
    'message-content .markdown',
    'model-response',
    '.response-container .markdown',
    '.markdown',
  ],
  stopSelectors: [
    'button[aria-label*="Stop" i]',
    'button[aria-label*="Hentikan" i]',
    'button[aria-label*="停止" i]',
    'button.send-button.stop',
    'button.stop-button',
    'button:has(mat-icon[fonticon="stop"])',
    'button:has(mat-icon[data-mat-icon-name="stop"])',
  ],
  copySelectors: [
    'button[data-test-id="copy-button"]',
    'copy-button button',
    'button[aria-label*="Copy" i]',
    'button[aria-label*="复制" i]',
    'button[mattooltip*="Copy" i]',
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
      // Quill / rich-textarea contenteditable
      try {
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(input);
        sel.removeAllRanges();
        sel.addRange(range);
      } catch (e) {}
      let inserted = false;
      try {
        inserted = document.execCommand('insertText', false, ${promptVarName});
      } catch (e) {}
      if (!inserted) {
        const p = document.createElement('p');
        p.textContent = ${promptVarName};
        input.innerHTML = '';
        input.appendChild(p);
      }
      try {
        input.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: ${promptVarName} }));
        input.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: ${promptVarName} }));
      } catch (e) {}
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
  `,

  getSubmitScript: () => `
    const sendBtn = queryFirst(sendSels);
    const canClick = sendBtn && !sendBtn.disabled && sendBtn.classList &&
      !sendBtn.classList.contains('disabled') && sendBtn.getAttribute('aria-disabled') !== 'true';
    if (canClick) {
      try { sendBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); } catch {}
      try { sendBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); } catch {}
      try { sendBtn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); } catch {}
      try { sendBtn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true })); } catch {}
      sendBtn.click();
    } else {
      const fire = (type) => input.dispatchEvent(new KeyboardEvent(type, {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true,
      }));
      fire('keydown'); fire('keypress'); fire('keyup');
    }
  `,

  getIsGeneratingScript: () => `
    const isVisible = (el) => !!el && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.offsetParent !== null);
    for (const s of stopSels) {
      try {
        const el = document.querySelector(s);
        if (isVisible(el)) return true;
      } catch {}
    }
    const stopIcons = document.querySelectorAll('mat-icon[fonticon="stop"], mat-icon[data-mat-icon-name="stop"], .stop-icon');
    for (const icon of stopIcons) {
      if (isVisible(icon) && icon.closest('button, [role="button"]')) return true;
    }
    const streaming = document.querySelector('.response-container.streaming, [data-is-streaming="true"], model-response.streaming, model-response[is-generating="true"]');
    if (isVisible(streaming)) return true;
    const responses = document.querySelectorAll('model-response');
    if (responses.length > 0) {
      const lastResp = responses[responses.length - 1];
      if (lastResp) {
        const prog = lastResp.querySelector('mat-progress-bar, mat-progress-spinner, .mat-mdc-progress-spinner, [role="progressbar"], [aria-busy="true"], .loading-indicator, [class*="thinking-indicator" i]');
        if (isVisible(prog)) return true;
        const thoughts = lastResp.querySelector('model-thoughts, thought-process, [class*="thought-process" i]');
        if (isVisible(thoughts)) {
          const header = thoughts.querySelector('button, [role="button"], .thoughts-header, [class*="header" i]');
          const headerText = ((header && header.textContent) || '').replace(/\\s+/g, ' ').trim();
          if (headerText && /^(?:thinking|sedang berpikir|just a sec|sebentar|reasoning|memproses|menganalisis)/i.test(headerText)) {
            return true;
          }
          const md = lastResp.querySelector('message-content .markdown, .markdown');
          const mdText = ((md && md.textContent) || '').trim();
          if (!mdText) return true;
        }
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
      if (/google|apple|github|email|account|login|sign in|cookie|policy|terms/i.test(label)) continue;
      if (/\\b(continue|resume|继续生成|继续)\\b/i.test(label)) return b;
    }
    return null;
  `,

  getHasStoppedSignScript: () => `
    const chips = document.querySelectorAll('[class*="stopped" i], [class*="interrupted" i]');
    for (const el of chips) {
      if (el.offsetParent === null) continue;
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
    const isVisible = (el) => !!el && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.offsetParent !== null);
    const els = document.querySelectorAll(
      'model-response .animate-spin, model-response svg[class*="spin" i], .response-container.streaming, model-response [aria-busy="true"], model-response mat-progress-bar, model-response mat-progress-spinner, model-response [role="progressbar"], model-thoughts [aria-busy="true"], model-thoughts .animate-spin, model-thoughts mat-progress-spinner'
    );
    for (const el of els) {
      if (isVisible(el)) {
        if (el.closest('nav, aside, header, [role="navigation"], [class*="sidebar" i], [class*="history" i], form, [class*="composer" i]')) continue;
        return true;
      }
    }
    const responses = document.querySelectorAll('model-response');
    if (responses.length > 0) {
      const lastResp = responses[responses.length - 1];
      const thoughts = lastResp && lastResp.querySelector('model-thoughts, thought-process, [class*="thought-process" i]');
      if (isVisible(thoughts)) {
        const md = lastResp.querySelector('message-content .markdown, .markdown');
        if (!((md && md.textContent) || '').trim()) return true;
      }
    }
    return false;
  `,

  getIsErrorScript: () => `
    const BUSY = /server is (?:busy|overloaded|temporarily unavailable)|too many requests|rate limit|network error|failed to fetch|请稍后重试|服务器繁忙|服务繁忙/i;
    const CHALLENGE = /captcha|verify (?:you are )?human|unusual traffic|security check|challenge|人机验证|安全验证/i;
    const els = document.querySelectorAll('[role="alert"], [class*="error" i], [class*="captcha" i]');
    for (const el of els) {
      if (el.offsetParent !== null) {
        const text = (el.textContent || '').trim();
        if ((BUSY.test(text) || CHALLENGE.test(text)) && text.length < 500) return text;
      }
    }
    return null;
  `,

  getCleanResponseScript: () => `
    clone.querySelectorAll(
      'copy-button, [class*="response-footer" i], [class*="actions" i], [class*="toolbar" i], [class*="feedback" i], [class*="thumb" i]'
    ).forEach(el => {
      if (el.closest('pre, code')) return;
      el.remove();
    });
  `,
}
