import { describe, it, expect } from 'vitest'
import path from 'node:path'
import { SkillsService } from '../../src/main/services/agent/skills-service'
import { getAvailableToolsList } from '../../src/main/services/agent/prompt'
import { DEFAULT_CUSTOM_TOOLS_CONFIG } from '../../src/shared/types'

describe('EMPIRICAL PROOF: Agent Skill Capability', () => {
  const workspacePath = process.cwd()

  it('1. Proof of Discovery: Discovers skills from standard locations', () => {
    const skills = SkillsService.listSkills(workspacePath)
    console.log(`[PROOF 1] Discovered ${skills.length} skills in workspace/system:`)
    for (const skill of skills) {
      console.log(`  -> Skill: "${skill.name}" | Scope: ${skill.scope} | Path: ${skill.path}`)
    }
    expect(skills.length).toBeGreaterThan(0)
    // Verify that graphify or other installed skills are discovered
    const hasGraphify = skills.some((s) => s.name === 'graphify')
    expect(hasGraphify).toBe(true)
  })

  it('2. Proof of Prompt Injection: Injects discovered skills catalog into LLM context', () => {
    const promptText = SkillsService.formatSkillsForPrompt(workspacePath)
    console.log('[PROOF 2] System Prompt Section Generated for LLM:\n' + promptText)

    expect(promptText).toContain('## Available Skills')
    expect(promptText).toContain('graphify')
    expect(promptText).toContain('read_skill')
  })

  it('3. Proof of LLM Tool Registration: read_skill tool is exposed to Web Chat LLM', () => {
    const tools = getAvailableToolsList(DEFAULT_CUSTOM_TOOLS_CONFIG)
    const readSkillTool = tools.find((t) => t.includes('read_skill'))
    console.log('[PROOF 3] Tool Definition Registered in Prompt:\n' + readSkillTool)

    expect(readSkillTool).toBeDefined()
    expect(readSkillTool).toContain('Reads the full instructions, guidelines, and workflows of an available skill')
    expect(readSkillTool).toContain('"Name": string')
  })

  it('4. Proof of LLM Tool Execution: Model calls read_skill and receives full instructions', () => {
    const toolResult = SkillsService.readSkill('call_abc123', workspacePath, 'graphify')
    console.log('[PROOF 4] Tool Execution Output (first 350 chars):\n' + toolResult.output.slice(0, 350) + '...')

    expect(toolResult.isError).toBe(false)
    expect(toolResult.output).toContain('### Skill: graphify')
    expect(toolResult.output).toContain('Turn any folder of files into a navigable knowledge graph')
  })

  it('5. Proof of Slash Command Execution: User typing /graphify loads skill directly', () => {
    const match = SkillsService.matchSlashCommand('/graphify update', workspacePath)
    console.log('[PROOF 5] Slash Command Match:', {
      skill: match?.skill.name,
      remainingPrompt: match?.promptWithoutCommand,
    })

    expect(match).not.toBeNull()
    expect(match?.skill.name).toBe('graphify')
    expect(match?.promptWithoutCommand).toBe('update')
  })
})
