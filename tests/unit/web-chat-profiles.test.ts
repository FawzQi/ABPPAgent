import { describe, it, expect } from 'vitest'
import {
  getWebChatProfile,
  WEB_CHAT_PROFILES,
  deepseekProfile,
  qwenProfile,
  glmProfile,
} from '../../src/main/services/web-chat/profiles'
import { listWebChatTargets } from '../../src/main/services/web-chat/web-chat-service'

describe('Web Chat Provider Profiles', () => {
  it('registers all 5 core personalized profiles (deepseek, qwen, glm, chatgpt, gemini)', () => {
    expect(WEB_CHAT_PROFILES.deepseek).toBeDefined()
    expect(WEB_CHAT_PROFILES.chatgpt).toBeDefined()
    expect(WEB_CHAT_PROFILES.qwen).toBeDefined()
    expect(WEB_CHAT_PROFILES.glm).toBeDefined()
    expect((WEB_CHAT_PROFILES as any).kimi).toBeUndefined()
    expect(WEB_CHAT_PROFILES.gemini).toBeDefined()
  })

  it('provides DeepSeek profile with textarea injection and SVG rect detection', () => {
    const profile = getWebChatProfile('deepseek')
    expect(profile.id).toBe('deepseek')
    expect(profile.url).toBe('https://chat.deepseek.com/')
    expect(profile.inputSelectors).toContain('textarea#chat-input')
    expect(profile.sendSelectors).toContain('div[role="button"][aria-disabled="false"][class*="send"]')

    const injectScript = profile.getInjectPromptScript('testPrompt')
    expect(injectScript).toContain('HTMLTextAreaElement.prototype')

    const isGenScript = profile.getIsGeneratingScript()
    expect(isGenScript).toContain('svg rect')

    const isPausedScript = profile.getIsPausedScript()
    expect(isPausedScript).toContain('继续生成')
    expect(isPausedScript).toContain('.ds-button')

    expect(profile.getHasStoppedSignScript).toBeDefined()
    const stoppedScript = profile.getHasStoppedSignScript!()
    expect(stoppedScript).toContain('stopped')
    expect(stoppedScript).toContain('已停止')

    const cleanScript = profile.getCleanResponseScript()
    expect(cleanScript).toContain('.ds-thought')

    expect(profile.getIsErrorScript).toBeDefined()
    const errorScript = profile.getIsErrorScript!()
    expect(errorScript).toContain('server is')
    expect(errorScript).toContain('服务器繁忙')
  })


  it('provides ChatGPT profile with ProseMirror injection and send-button submission', () => {
    const profile = getWebChatProfile('chatgpt')
    expect(profile.id).toBe('chatgpt')
    expect(profile.url).toBe('https://chatgpt.com/')
    expect(profile.inputSelectors).toContain('div#prompt-textarea.ProseMirror')
    expect(profile.sendSelectors).toContain('button[data-testid="send-button"]')

    const injectScript = profile.getInjectPromptScript('testPrompt')
    expect(injectScript).toContain('insertText')
    expect(injectScript).toContain('ProseMirror')
    expect(() => new Function(injectScript)).not.toThrow()

    const submitScript = profile.getSubmitScript()
    expect(submitScript).toContain('queryFirst(sendSels)')
    expect(() => new Function(submitScript)).not.toThrow()

    // ChatGPT needs a trusted main-process Enter to submit.
    expect(profile.submitViaTrustedEnter).toBe(true)
    expect(profile.useCdpInjection).toBe(true)
    expect(profile.copySelectors).toContain('button[aria-label*="Salin" i]')

    const isGenScript = profile.getIsGeneratingScript()
    expect(() => new Function('stopSels', isGenScript)).not.toThrow()
    expect(isGenScript).not.toContain('button[data-testid="composer-speech-button"]')

    const cleanScript = profile.getCleanResponseScript()
    expect(() => new Function(cleanScript)).not.toThrow()
    expect(profile.getIsErrorScript).toBeDefined()
    expect(() => new Function(profile.getIsErrorScript!())).not.toThrow()
  })

  it('provides Gemini profile with CDP injection and trusted Enter submit', () => {
    const profile = getWebChatProfile('gemini')
    expect(profile.id).toBe('gemini')
    expect(profile.url).toBe('https://gemini.google.com/app')
    expect(profile.inputSelectors).toContain('rich-textarea div[contenteditable="true"]')
    expect(profile.sendSelectors).toContain('button.send-button:not([disabled])')
    expect(profile.useCdpInjection).toBe(true)
    expect(profile.submitViaTrustedEnter).toBe(true)

    const injectScript = profile.getInjectPromptScript('testPrompt')
    expect(() => new Function(injectScript)).not.toThrow()

    const submitScript = profile.getSubmitScript()
    expect(() => new Function(submitScript)).not.toThrow()

    const isGenScript = profile.getIsGeneratingScript()
    expect(() => new Function('stopSels', isGenScript)).not.toThrow()
    expect(isGenScript).toContain('model-thoughts')
    expect(isGenScript).toContain('mat-progress-bar')
    expect(isGenScript).toContain('sedang berpikir')

    const isBusyScript = profile.getIsBusyScript()
    expect(() => new Function(isBusyScript)).not.toThrow()
    expect(isBusyScript).toContain('model-thoughts')
    expect(profile.stopSelectors).toContain('button[aria-label*="Hentikan" i]')
    expect(profile.stopSelectors).toContain('button.send-button.stop')

    const cleanScript = profile.getCleanResponseScript()
    expect(() => new Function('clone', cleanScript)).not.toThrow()
  })

  it('provides Qwen profile with textarea injection, send/stop selectors, and thought stripping', () => {
    const profile = getWebChatProfile('qwen')
    expect(profile.id).toBe('qwen')
    expect(profile.url).toBe('https://chat.qwen.ai/')
    expect(profile.inputSelectors).toContain('textarea.message-input-textarea')
    expect(profile.useCdpInjection).toBe(true)
    expect(profile.submitViaTrustedEnter).toBe(true)
    expect(profile.sendSelectors).toContain('button.send-button:not(.disabled)')
    expect(profile.stopSelectors).toContain('button.stop-button')
    expect(profile.stopSelectors).toContain('button[aria-label*="停止" i]')
    expect(profile.copySelectors).toContain('button.copy-response-button')
    expect(profile.responseSelectors[0]).toContain('.chat-response-message')

    const injectScript = profile.getInjectPromptScript('testPrompt')
    expect(injectScript).toContain('HTMLTextAreaElement.prototype')

    const isBusyScript = profile.getIsBusyScript()
    expect(isBusyScript).toContain('qwen-chat-thinking-status-card-loading')

    const cleanScript = profile.getCleanResponseScript()
    expect(cleanScript).toContain('qwen-chat-thinking-status-card-content')
  })

  it('provides GLM profile with textarea#chat-input and sendMessageButton', () => {
    const profile = getWebChatProfile('glm')
    expect(profile.id).toBe('glm')
    expect(profile.url).toBe('https://chat.z.ai/')
    expect(profile.inputSelectors).toContain('textarea#chat-input')
    expect(profile.useCdpInjection).toBe(true)
    expect(profile.submitViaTrustedEnter).toBe(true)
    expect(profile.sendSelectors).toContain('button.sendMessageButton:not(:disabled)')
    expect(profile.sendSelectors).toContain('#send-message-button')
    expect(profile.responseSelectors).toContain('div.chat-assistant')
    expect(profile.responseSelectors).toContain('div.markdown-prose')
    expect(profile.responseSelectors).toContain('div.markdown')
    expect(profile.responseSelectors[0]).toContain('[data-message-role="assistant"]')
    expect(profile.copySelectors).not.toContain('button.copy-code-button')
    expect(profile.copySelectors).toContain('button[aria-label="Copy"]')

    const injectScript = profile.getInjectPromptScript('testPrompt')
    expect(injectScript).toContain('HTMLTextAreaElement.prototype')

    const submitScript = profile.getSubmitScript()
    expect(submitScript).toContain('PointerEvent')

    const isBusyScript = profile.getIsBusyScript()
    expect(isBusyScript).toContain('thinking-chain-container')

    const cleanScript = profile.getCleanResponseScript()
    expect(cleanScript).toContain('thinking-chain-container')
  })

  it('declares a login URL pattern matching each provider sign-in page', () => {
    const cases: Array<[string, string, string]> = [
      ['deepseek', 'https://chat.deepseek.com/sign_in', 'https://chat.deepseek.com/'],
      ['qwen', 'https://chat.qwen.ai/auth', 'https://chat.qwen.ai/'],
      ['glm', 'https://chat.z.ai/signin?redirect=%2F', 'https://chat.z.ai/'],
    ]
    for (const [id, signInUrl, chatUrl] of cases) {
      const profile = getWebChatProfile(id as 'deepseek' | 'qwen' | 'glm')
      expect(profile.loginUrlPattern).toBeTruthy()
      const pattern = new RegExp(profile.loginUrlPattern!, 'i')
      expect(pattern.test(new URL(signInUrl).pathname)).toBe(true)
      expect(pattern.test(new URL(chatUrl).pathname)).toBe(false)
    }
  })

  it('falls back gracefully for unknown provider IDs', () => {
    const unknown = getWebChatProfile('custom_llm' as any)
    expect(unknown.id).toBe('custom_llm')
    expect(unknown.label).toBe('custom_llm')
    expect(unknown.inputSelectors.length).toBeGreaterThan(0)
    expect(unknown.getInjectPromptScript('p')).toContain('DataTransfer')
    expect(unknown.getSubmitScript()).toContain('PointerEvent')
  })

  it('ensures all profile script snippets are valid JavaScript', () => {
    const targets = [deepseekProfile, qwenProfile, glmProfile]
    for (const p of targets) {
      expect(() => new Function('promptVal', 'input', 'queryFirst', 'inputSels', 'sleep', `return (async () => { ${p.getInjectPromptScript('promptVal')} })()`)).not.toThrow()
      expect(() => new Function('input', 'queryFirst', 'sendSels', 'inputSels', 'sleep', `return (async () => { ${p.getSubmitScript()} })()`)).not.toThrow()
      expect(() => new Function('stopSels', p.getIsGeneratingScript())).not.toThrow()
      expect(() => new Function(p.getIsPausedScript())).not.toThrow()
      expect(() => new Function(p.getIsBusyScript())).not.toThrow()
      if (p.getHasStoppedSignScript) {
        expect(() => new Function(p.getHasStoppedSignScript!())).not.toThrow()
      }
      if (p.getIsErrorScript) {
        expect(() => new Function(p.getIsErrorScript!())).not.toThrow()
      }
      expect(() => new Function('clone', p.getCleanResponseScript())).not.toThrow()
    }
  })

})
