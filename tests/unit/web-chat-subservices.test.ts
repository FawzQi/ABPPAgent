import { describe, it, expect } from 'vitest'
import { WEB_CHAT_PROFILES } from '../../src/main/services/web-chat/profiles'
import { buildStatusInspectionScript } from '../../src/main/services/web-chat/status-tracker'
import {
  buildCleanAssistantTextFunction,
  buildCollectCopyCandidatesScript,
  buildScrapeLatestAssistantResponseScript,
} from '../../src/main/services/web-chat/response-extractor'
import { buildScript, buildPagePreflightScript, buildSubmitStatusScript, isChallengePage } from '../../src/main/services/web-chat/prompt-delivery'

describe('Web Chat Sub-Services Script Generation & Logic', () => {
  it('generates valid status inspection scripts for each profile', () => {
    for (const [id, profile] of Object.entries(WEB_CHAT_PROFILES)) {
      const script = buildStatusInspectionScript(profile)
      expect(script).toContain('__AnythingButProPlanWebChatStatus')
      expect(script).toContain('isPaused()')
      expect(script).toContain('isGenerating()')
      expect(script).toContain('isBusy()')
      expect(script).toContain('return \'idle\'')
    }
  })

  it('generates clean assistant text scripts embedding provider rules', () => {
    const deepseekScript = buildCleanAssistantTextFunction(WEB_CHAT_PROFILES.deepseek)
    expect(deepseekScript).toContain('cleanAssistantText')
    expect(deepseekScript).toContain('.ds-thought')

    const qwenScript = buildCleanAssistantTextFunction(WEB_CHAT_PROFILES.qwen)
    expect(qwenScript).toContain('qwen-chat-thinking-status-card-content')

    const glmScript = buildCleanAssistantTextFunction(WEB_CHAT_PROFILES.glm)
    expect(glmScript).toContain('thinking-chain-container')
  })

  it('generates copy candidate extraction scripts with sorting and filtering', () => {
    const script = buildCollectCopyCandidatesScript(WEB_CHAT_PROFILES.deepseek)
    expect(script).toContain('__AnythingButProPlanCopyCandidates')
    expect(script).toContain('isCodeBlockControl')
    expect(script).toContain('compareDocumentPosition')
  })

  it('generates scrape assistant response script', () => {
    const script = buildScrapeLatestAssistantResponseScript(WEB_CHAT_PROFILES.deepseek)
    expect(script).toContain('cleanAssistantText')
    expect(script).toContain('queryTopLevelTurns')
  })

  it('generates prompt delivery script with injection and polling loop', () => {
    const script = buildScript(WEB_CHAT_PROFILES.deepseek, 'Hello DeepSeek', 1000, 50, 150)
    expect(script).toContain('HTMLTextAreaElement.prototype')
    expect(script).toContain('Hello DeepSeek')
    expect(script).toContain('scrollToBottom')
    expect(script).toContain('__AnythingButProPlanWebChatAbort')
  })

  it('includes stability gating for incomplete provider generations', () => {
    const script = buildScript(WEB_CHAT_PROFILES.deepseek, 'Run tests', 1000, 50, 150)
    expect(script).toContain('stable: false')
    expect(script).toContain('Timed out waiting for a response')
  })

  it('hands off trusted-submit providers to a main-process Enter instead of an in-page submit', () => {
    const script = buildScript(WEB_CHAT_PROFILES.chatgpt, 'Hi', 1000, 50, 150, { trustedSubmit: true })
    expect(script).toContain('needsTrustedSubmit: true')
    expect(script).toContain('baseline')
    expect(script).toContain('Prompt injection produced an empty composer')
  })

  it('skips re-injection on a trusted-submit monitor pass', () => {
    const script = buildScript(WEB_CHAT_PROFILES.chatgpt, 'Hi', 1000, 50, 150, {
      baseline: { count: 3, text: 'prev' },
    })
    expect(script).not.toContain('needsTrustedSubmit: true')
    expect(script).toContain('3')
  })

  it('builds a submit status script that checks composer clear and thinking/busy indicators for all profiles', () => {
    for (const profile of Object.values(WEB_CHAT_PROFILES)) {
      const script = buildSubmitStatusScript(profile)
      expect(() => new Function(script)).not.toThrow()
      expect(script).toContain('inputLen')
      expect(script).toContain('isGenerating')
      expect(script).toContain('isBusyIndicator')
    }
  })

  it('embeds default error and captcha detection when a profile omits getIsErrorScript', () => {
    const qwenScript = buildScript(WEB_CHAT_PROFILES.qwen, 'Hi', 1000, 50, 150)
    expect(qwenScript).toContain('isErrorCheck')
    expect(qwenScript).toContain('rate limit')
    expect(qwenScript).toContain('captcha')
  })

  it('builds a preflight script that detects signed-out providers before send', () => {
    const script = buildPagePreflightScript(WEB_CHAT_PROFILES.deepseek)
    expect(script).toContain('textarea#chat-input')
    expect(script).toContain('input[type="password"]')
    expect(script).toContain('loginRequired')
    expect(script).toContain('hasInput')
    expect(script).toContain('sign[_-]?in')
    expect(script).toContain('await sleep(250)')
    expect(script).toContain('location.href')
  })

  describe('isChallengePage challenge page vs tool call detection', () => {
    it('does NOT flag tool calls containing HTML CodeContent as challenge pages', () => {
      const toolCallJson = JSON.stringify({
        thought: 'Write compact single-file interactive diagram instead.',
        tool_call_name: 'write_file',
        parameter: {
          TargetFile: '/data/arts/AnythingButProPlan/docs/workflow.html',
          CodeContent: '<!doctype html>\n<html lang="en">\n<head>\n<title>Diagram</title>\n</head>\n<body><div>App</div></body></html>',
        },
      }, null, 2)

      expect(isChallengePage(toolCallJson)).toBe(false)
    })

    it('does NOT flag markdown code fences containing HTML as challenge pages', () => {
      const markdownCode = 'Here is the requested page:\n```html\n<!doctype html>\n<html lang="en">\n<body>Test</body>\n</html>\n```'
      expect(isChallengePage(markdownCode)).toBe(false)
    })

    it('does NOT flag ordinary chat assistant text as challenge pages', () => {
      expect(isChallengePage('Hello! How can I help you with your codebase today?')).toBe(false)
      expect(isChallengePage('Here is a summary: <html> tags can be used in React.')).toBe(false)
    })

    it('DOES flag Cloudflare / bot verification challenge HTML pages', () => {
      const cloudflareHtml = '<!doctype html>\n<html><head><title>Just a moment...</title></head><body><div id="challenge-running">Checking browser</div></body></html>'
      expect(isChallengePage(cloudflareHtml)).toBe(true)

      const turnstileHtml = '<!DOCTYPE html><html><head><title>Attention Required! | Cloudflare</title></head><body><div class="cf-browser-verification">Please solve captcha</div></body></html>'
      expect(isChallengePage(turnstileHtml)).toBe(true)
    })
  })
})
