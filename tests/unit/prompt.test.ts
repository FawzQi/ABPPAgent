import { describe, it, expect } from 'vitest'
import {
  formatAvailableTools,
  appendToolJsonFormatRule,
  buildToolFormatWarningPrompt,
  buildSystemPrompt,
  formatUserPromptContext,
  getAvailableToolsList,
} from '../../src/main/services/agent/prompt'
import { DEFAULT_CUSTOM_TOOLS_CONFIG } from '../../src/shared/types'

describe('prompt formatting and tools rule helpers', () => {
  it('formats all enabled available tools with descriptions and schemas', () => {
    const tools = formatAvailableTools(DEFAULT_CUSTOM_TOOLS_CONFIG)
    expect(tools).toContain('run_command')
    expect(tools).toContain('read_file')
    expect(tools).toContain('read_file_full')
    expect(tools).toContain('write_file')
    expect(tools).toContain('replace_file_content')
    expect(tools).toContain('list_directory')
    expect(tools).toContain('ask_user')
    expect(tools).toContain('finish')
    expect(tools).toContain('gitnexus_query')
    expect(tools).toContain('grep_search')
  })

  it('leaves prompt clean with no default per-turn suffix rules', () => {
    const prompt = 'Please implement feature X in the project.'
    const result = appendToolJsonFormatRule(prompt)

    expect(result).toBe(prompt)
    expect(result).not.toContain('"tool_call_name"')
    expect(result).not.toContain('Reminder:')
  })

  it('supports custom per-turn suffix and prevents duplicating custom suffix', () => {
    const prompt = 'Do task A'
    const customSuffix = '### My Custom Format\nAlways reply with { "custom": true }'

    const result = appendToolJsonFormatRule(prompt, customSuffix)
    expect(result).toBe(`${prompt}\n\n${customSuffix}`)

    const repeated = appendToolJsonFormatRule(result, customSuffix)
    expect(repeated).toBe(result)
  })

  it('interpolates {{prompt}} when custom per-turn suffix contains the placeholder', () => {
    const prompt = 'Fix bug in login'
    const customSuffixWithPlaceholder = '# System Wrapper\nGoal:\n{{prompt}}\n\nRule: Output JSON only.'

    const result = appendToolJsonFormatRule(prompt, customSuffixWithPlaceholder)
    expect(result).toBe('# System Wrapper\nGoal:\nFix bug in login\n\nRule: Output JSON only.')
  })

  it('builds a minimal recovery prompt without strict format rules', () => {
    const warning = buildToolFormatWarningPrompt(DEFAULT_CUSTOM_TOOLS_CONFIG, 'Response was plain text')
    expect(warning).toContain('Response was plain text')
    expect(warning).not.toContain('Tools JSON Format')
  })

  it('interpolates custom recovery prompt template with {{details}} and {{availableTools}}', () => {
    const customRecovery = `# Custom Retry
Error: {{details}}
Active Tools:
{{availableTools}}
Please retry now.`

    const warning = buildToolFormatWarningPrompt(
      DEFAULT_CUSTOM_TOOLS_CONFIG,
      'Invalid JSON syntax',
      customRecovery,
    )

    expect(warning).toContain('# Custom Retry')
    expect(warning).toContain('Invalid JSON syntax')
    expect(warning).toContain('Active Tools:\n1. run_command')
    expect(warning).toContain('Please retry now.')
    expect(warning).not.toContain('{{details}}')
    expect(warning).not.toContain('{{availableTools}}')
  })

  it('builds minimal context-only prompt with workspace and project context (no role/rules)', () => {
    const sysPrompt = buildSystemPrompt('/data/workspace', '# Context', DEFAULT_CUSTOM_TOOLS_CONFIG)
    expect(sysPrompt).toContain('Workspace: /data/workspace')
    expect(sysPrompt).toContain('# Context')
    expect(sysPrompt).not.toContain('You are an expert')
    expect(sysPrompt).not.toContain('## Strict Output Format')
  })

  it('includes check_capabilities in getAvailableToolsList', () => {
    const tools = getAvailableToolsList(DEFAULT_CUSTOM_TOOLS_CONFIG)
    const checkCap = tools.find((t) => t.includes('check_capabilities'))
    expect(checkCap).toBeDefined()
    expect(checkCap).toContain('Inspects the agent\'s active capabilities')
  })

  it('formats minimal user prompt context with workspace path only', () => {
    const context = formatUserPromptContext('/data/my-workspace', DEFAULT_CUSTOM_TOOLS_CONFIG, '## Available Skills\n- my-skill')
    expect(context).toBe('Workspace: /data/my-workspace')
    expect(context).not.toContain('## Available Tools')
  })
})
