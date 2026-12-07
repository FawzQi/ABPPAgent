import { describe, it, expect } from 'vitest'
import {
  TOOL_REGISTRY,
  getToolDefinition,
  getEnabledTools,
  registryRequiredParameters,
  registryPathArgs,
  registryMutatingTools,
  renderToolMenu,
} from '../../src/main/services/tools/registry'
import { TOOL_REQUIRED_PARAMETERS, TOOL_PARAMETER_ALLOWLIST } from '../../src/main/services/agent/parser'
import { isMutatingTool } from '../../src/main/services/agent/tool-policy'
import { getAvailableToolsList } from '../../src/main/services/agent/prompt'
import { DEFAULT_CUSTOM_TOOLS_CONFIG } from '../../src/shared/types'

describe('tool registry', () => {
  it('has unique tool names', () => {
    const names = TOOL_REGISTRY.map((tool) => tool.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it('keeps the parser required-parameter table in sync', () => {
    for (const tool of TOOL_REGISTRY) {
      expect(TOOL_REQUIRED_PARAMETERS[tool.name]).toEqual(registryRequiredParameters(tool.name))
    }
    expect(TOOL_REQUIRED_PARAMETERS.finish).toEqual(['summary'])
  })

  it('keeps the mutating-tool classification in sync', () => {
    for (const tool of TOOL_REGISTRY) {
      expect(isMutatingTool(tool.name)).toBe(tool.mutating)
    }
  })

  it('exposes every registered path argument', () => {
    expect(registryPathArgs('read_file')).toContain('AbsolutePath')
    expect(registryPathArgs('multi_edit')).toEqual([])
    expect(registryPathArgs('move_file')).toEqual(['SourcePath', 'TargetPath'])
    expect(registryPathArgs('git_commit')).toContain('Files')
  })

  it('respects capability gates', () => {
    const disabled = getEnabledTools({
      ...DEFAULT_CUSTOM_TOOLS_CONFIG,
      enableRunCommand: false,
      enableGitnexus: false,
      enableGrep: false,
    })
    const names = disabled.map((tool) => tool.name)
    expect(names).not.toContain('run_command')
    expect(names).not.toContain('gitnexus_query')
    expect(names).not.toContain('grep_search')
    expect(names).toContain('read_file')
    expect(names).toContain('finish')
  })

  it('renders a numbered menu that starts at 1', () => {
    const menu = renderToolMenu(DEFAULT_CUSTOM_TOOLS_CONFIG)
    expect(menu[0].startsWith('1. run_command')).toBe(true)
    expect(menu.some((line) => line.includes('read_file'))).toBe(true)
    expect(menu.join('\n')).toContain('"CommandLine"')
  })

  it('resolves definitions by name', () => {
    expect(getToolDefinition('apply_patch')?.mutating).toBe(true)
    expect(getToolDefinition('git_status')?.mutating).toBe(false)
    expect(getToolDefinition('does_not_exist')).toBeUndefined()
    expect(registryMutatingTools().has('git_commit')).toBe(true)
  })

  it('allowlists every registered parameter so JSON salvage keeps it', () => {
    for (const tool of TOOL_REGISTRY) {
      const allowlist = TOOL_PARAMETER_ALLOWLIST[tool.name]
      expect(allowlist, `${tool.name} has an allowlist entry`).toBeDefined()
      for (const param of tool.params) {
        expect(
          allowlist.has(param.name.toLowerCase()),
          `${tool.name}.${param.name} must be in TOOL_PARAMETER_ALLOWLIST`,
        ).toBe(true)
      }
    }
  })

  it('lists every enabled registry tool in the prompt schema', () => {
    const schema = getAvailableToolsList(DEFAULT_CUSTOM_TOOLS_CONFIG).join('\n')
    for (const tool of getEnabledTools(DEFAULT_CUSTOM_TOOLS_CONFIG)) {
      expect(schema, `${tool.name} must appear in the prompt schema`).toContain(tool.name)
    }
  })
})
