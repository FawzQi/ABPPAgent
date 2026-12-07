import type { CustomToolsConfig } from '@shared/types'
import { DEFAULT_CUSTOM_TOOLS_CONFIG } from '@shared/types'
import { renderToolMenu } from '../tools/registry'
import type { ToolCallDiagnostic } from './parser'
import {
  DEFAULT_BASE_PROMPT_TEMPLATE,
  DEFAULT_PER_TURN_SUFFIX_TEMPLATE,
  DEFAULT_RECOVERY_PROMPT_TEMPLATE,
} from './base-prompt'

export function getAvailableToolsList(
  customTools: CustomToolsConfig = DEFAULT_CUSTOM_TOOLS_CONFIG,
): string[] {
  return renderToolMenu(customTools)
}

export function formatAvailableTools(
  customTools: CustomToolsConfig = DEFAULT_CUSTOM_TOOLS_CONFIG,
): string {
  return getAvailableToolsList(customTools).join('\n\n')
}

export function appendToolJsonFormatRule(prompt: string, customSuffix?: string): string {
  const suffix = customSuffix !== undefined ? customSuffix : DEFAULT_PER_TURN_SUFFIX_TEMPLATE
  if (!suffix || !suffix.trim()) {
    return prompt.trim()
  }
  const RULE_HEADER = '### Strict Response Requirement (MANDATORY)'

  if (suffix.includes('{{prompt}}')) {
    return suffix.replaceAll('{{prompt}}', prompt.trim()).trim()
  }

  if (suffix.includes(RULE_HEADER) && prompt.includes(RULE_HEADER)) {
    return prompt
  }

  if (prompt.includes(suffix.trim())) {
    return prompt
  }

  return `${prompt.trim()}\n\n${suffix.trim()}`
}

export function buildToolFormatWarningPrompt(
  customTools: CustomToolsConfig = DEFAULT_CUSTOM_TOOLS_CONFIG,
  detailsOrDiagnostic?: string | ToolCallDiagnostic,
  customTemplate?: string,
): string {
  const toolsFormatted = formatAvailableTools(customTools)
  const template =
    customTemplate && customTemplate.trim().length > 0
      ? customTemplate
      : DEFAULT_RECOVERY_PROMPT_TEMPLATE

  let prompt = template

  let detailsFormatted = ''
  if (detailsOrDiagnostic && typeof detailsOrDiagnostic === 'object') {
    const diag = detailsOrDiagnostic as ToolCallDiagnostic
    const sections: string[] = []
    sections.push(`### Issue Detected:\n${diag.message}`)
    if (diag.suggestion) {
      sections.push(`**Recommendation**: ${diag.suggestion}`)
    }
    if (diag.correctionExample) {
      sections.push(`**Exact Correction Example**:\n\`\`\`json\n${diag.correctionExample}\n\`\`\``)
    }
    detailsFormatted = `\n${sections.join('\n\n')}\n`
  } else if (typeof detailsOrDiagnostic === 'string' && detailsOrDiagnostic.trim().length > 0) {
    detailsFormatted = `\nDetails: ${detailsOrDiagnostic.trim()}\n`
  }

  if (prompt.includes('{{details}}')) {
    prompt = prompt.replaceAll('{{details}}', detailsFormatted)
  } else if (detailsFormatted && !prompt.includes(detailsFormatted)) {
    prompt = `${prompt}\n\n${detailsFormatted.trim()}`
  }

  if (prompt.includes('{{availableTools}}')) {
    prompt = prompt.replaceAll('{{availableTools}}', toolsFormatted)
  }

  return prompt.trim()
}

export function buildSystemPrompt(
  workspacePath: string,
  projectContext?: string,
  customTools: CustomToolsConfig = DEFAULT_CUSTOM_TOOLS_CONFIG,
  customTemplate?: string,
  skillsContext?: string,
): string {
  const toolsText = formatAvailableTools(customTools)
  const template =
    customTemplate && customTemplate.trim().length > 0
      ? customTemplate
      : DEFAULT_BASE_PROMPT_TEMPLATE

  let prompt = template
  if (prompt.includes('{{workspacePath}}')) {
    prompt = prompt.replaceAll('{{workspacePath}}', workspacePath)
  } else if (!prompt.includes(workspacePath)) {
    prompt = `${prompt}\n\n## Workspace Directory\n${workspacePath}`
  }

  if (prompt.includes('{{projectContext}}')) {
    prompt = prompt.replaceAll('{{projectContext}}', projectContext ? `${projectContext}\n` : '')
  } else if (projectContext) {
    prompt = `${prompt}\n\n${projectContext}`
  }

  if (prompt.includes('{{availableTools}}')) {
    prompt = prompt.replaceAll('{{availableTools}}', toolsText)
  }

  if (prompt.includes('{{availableSkills}}')) {
    prompt = prompt.replaceAll('{{availableSkills}}', skillsContext ? `${skillsContext}\n` : '')
  } else if (skillsContext && skillsContext.trim().length > 0) {
    prompt = `${prompt}\n\n${skillsContext.trim()}`
  }

  return prompt.replace(/\n{3,}/g, '\n\n').trim()
}

export function formatUserPromptContext(
  workspacePath: string,
  _customTools: CustomToolsConfig = DEFAULT_CUSTOM_TOOLS_CONFIG,
  _skillsContext?: string,
): string {
  return `Workspace: ${workspacePath}`
}
