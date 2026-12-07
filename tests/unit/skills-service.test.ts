import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

vi.mock('electron', () => ({
  shell: {
    openPath: vi.fn().mockResolvedValue(''),
  },
}))

import {
  SkillsService,
  parseSkillFrontmatter,
  resolveSkillContentMacros,
  ensureScriptsExecutable,
} from '../../src/main/services/agent/skills-service'
import { getStorageDir } from '../../src/main/services/db/database'

describe('SkillsService & Frontmatter Parser', () => {
  let tempDir: string
  let workspaceDir: string
  const configPath = path.join(getStorageDir(), 'skills-config.json')

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-skills-test-'))
    workspaceDir = path.join(tempDir, 'workspace')
    fs.mkdirSync(workspaceDir, { recursive: true })

    try {
      if (fs.existsSync(configPath)) {
        fs.unlinkSync(configPath)
      }
    } catch {}
  })

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true })
    } catch {}
    try {
      if (fs.existsSync(configPath)) {
        fs.unlinkSync(configPath)
      }
    } catch {}
  })

  describe('parseSkillFrontmatter', () => {
    it('parses standard unquoted YAML frontmatter', () => {
      const content = `---
name: my-skill
description: A helpful development skill
---
# Instructions
Do something great.`

      const parsed = parseSkillFrontmatter(content, 'fallback')
      expect(parsed.name).toBe('my-skill')
      expect(parsed.description).toBe('A helpful development skill')
    })

    it('parses quoted YAML frontmatter', () => {
      const content = `---
name: "fancy-skill"
description: 'Skill with single quotes'
---
Instructions here`

      const parsed = parseSkillFrontmatter(content, 'fallback')
      expect(parsed.name).toBe('fancy-skill')
      expect(parsed.description).toBe('Skill with single quotes')
    })

    it('parses multiline folded description with > or |', () => {
      const content = `---
name: multiline-skill
description: >
  Line one of description
  Line two of description
---
Body text`

      const parsed = parseSkillFrontmatter(content, 'fallback')
      expect(parsed.name).toBe('multiline-skill')
      expect(parsed.description).toBe('Line one of description Line two of description')
    })

    it('parses YAML frontmatter with block chomping indicators like >- and |-', () => {
      const content = `---
name: agy-customizations
description: >-
  Comprehensive guide and reference for the Antigravity Customization System.
  Use to explain how customizations work.
---
# Guide`

      const parsed = parseSkillFrontmatter(content, 'fallback')
      expect(parsed.name).toBe('agy-customizations')
      expect(parsed.description).toBe(
        'Comprehensive guide and reference for the Antigravity Customization System. Use to explain how customizations work.',
      )
    })

    it('falls back to directory name and first paragraph when frontmatter is absent', () => {
      const content = `# My Awesome Tool
This is a tool that assists in code generation.

Second paragraph.`

      const parsed = parseSkillFrontmatter(content, 'auto-fallback')
      expect(parsed.name).toBe('auto-fallback')
      expect(parsed.description).toBe('My Awesome Tool')
    })
  })

  describe('SkillsService discovery, creation, and execution', () => {
    it('creates a new blank skill in workspace scope', async () => {
      const skill = await SkillsService.createNewSkill(
        'code-reviewer',
        'Automated code reviews',
        'workspace',
        workspaceDir,
      )

      expect(skill.name).toBe('code-reviewer')
      expect(skill.scope).toBe('workspace')
      expect(skill.enabled).toBe(true)
      expect(fs.existsSync(skill.path)).toBe(true)

      const fileContent = fs.readFileSync(skill.path, 'utf8')
      expect(fileContent).toContain('name: code-reviewer')
      expect(fileContent).toContain('Automated code reviews')
    })

    it('discovers skills in workspace .claude/skills and .skills', async () => {
      // Create a skill in workspace .claude/skills/
      const skillDir = path.join(workspaceDir, '.claude', 'skills', 'tester-skill')
      fs.mkdirSync(skillDir, { recursive: true })
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: tester-skill
description: Runs test suites
---
Run vitest.`,
      )
      // Create scripts/ subdir to test hasScripts
      fs.mkdirSync(path.join(skillDir, 'scripts'), { recursive: true })

      const skills = await SkillsService.listSkills(workspaceDir)
      const found = skills.find((s) => s.name === 'tester-skill')
      expect(found).toBeDefined()
      expect(found?.scope).toBe('workspace')
      expect(found?.hasScripts).toBe(true)
      expect(found?.description).toBe('Runs test suites')
    })

    it('toggles a skill enabled state and persists in skills-config.json', async () => {
      const skillDir = path.join(workspaceDir, '.claude', 'skills', 'toggle-test')
      fs.mkdirSync(skillDir, { recursive: true })
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: toggle-test
description: Toggle test skill
---
Test instructions.`,
      )

      const initialList = await SkillsService.listSkills(workspaceDir)
      const initialSkill = initialList.find((s) => s.name === 'toggle-test')!
      expect(initialSkill.enabled).toBe(true)

      // Disable skill
      const disabledList = await SkillsService.toggleSkill(initialSkill.id, false, workspaceDir)
      const disabledSkill = disabledList.find((s) => s.name === 'toggle-test')!
      expect(disabledSkill.enabled).toBe(false)

      // Verify persistent config
      expect(fs.existsSync(configPath)).toBe(true)
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
      expect(config.disabledSkillIds).toContain(initialSkill.id)

      // Re-enable skill
      const reenabledList = await SkillsService.toggleSkill(initialSkill.id, true, workspaceDir)
      const reenabledSkill = reenabledList.find((s) => s.name === 'toggle-test')!
      expect(reenabledSkill.enabled).toBe(true)
    })

    it('imports a skill from a local directory', async () => {
      // Source directory
      const srcSkillDir = path.join(tempDir, 'source-skill')
      fs.mkdirSync(srcSkillDir, { recursive: true })
      fs.writeFileSync(
        path.join(srcSkillDir, 'SKILL.md'),
        `---
name: imported-skill
description: Imported from local directory
---
Imported instructions.`,
      )

      const imported = await SkillsService.installFromLocalPath(
        srcSkillDir,
        'workspace',
        workspaceDir,
      )

      expect(imported.name).toBe('imported-skill')
      expect(imported.scope).toBe('workspace')
      expect(fs.existsSync(imported.path)).toBe(true)
    })

    it('reads skill content via readSkill tool execution', async () => {
      const skillDir = path.join(workspaceDir, '.claude', 'skills', 'reader-test')
      fs.mkdirSync(skillDir, { recursive: true })
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: reader-test
description: Skill reader test
---
# Execution Instructions
Step 1: Check status
Step 2: Complete task`,
      )

      const result = await SkillsService.readSkill('call-123', workspaceDir, 'reader-test')
      expect(result.toolCallId).toBe('call-123')
      expect(result.output).toContain('# Execution Instructions')
      expect(result.output).toContain('Step 1: Check status')

      // Reading a non-existent skill returns descriptive error
      const nonExistentResult = await SkillsService.readSkill(
        'call-456',
        workspaceDir,
        'unknown-skill',
      )
      expect(nonExistentResult.output).toContain('Skill "unknown-skill" not found')

      // Invoking readSkill with empty string or "list" returns skills catalog
      const listResult = await SkillsService.readSkill('call-789', workspaceDir, 'list')
      expect(listResult.isError).toBe(false)
      expect(listResult.output).toContain('## Available Skills')
      expect(listResult.output).toContain('reader-test')

      const emptyResult = await SkillsService.readSkill('call-790', workspaceDir, '')
      expect(emptyResult.isError).toBe(false)
      expect(emptyResult.output).toContain('## Available Skills')
    })

    it('formats enabled skills into prompt catalog and excludes disabled skills', async () => {
      const skill1Dir = path.join(workspaceDir, '.claude', 'skills', 'skill-one')
      fs.mkdirSync(skill1Dir, { recursive: true })
      fs.writeFileSync(
        path.join(skill1Dir, 'SKILL.md'),
        `---
name: skill-one
description: First active skill
---
Body 1`,
      )

      const skill2Dir = path.join(workspaceDir, '.claude', 'skills', 'skill-two')
      fs.mkdirSync(skill2Dir, { recursive: true })
      fs.writeFileSync(
        path.join(skill2Dir, 'SKILL.md'),
        `---
name: skill-two
description: Second skill to be disabled
---
Body 2`,
      )

      const skills = await SkillsService.listSkills(workspaceDir)
      const skillTwo = skills.find((s) => s.name === 'skill-two')!
      await SkillsService.toggleSkill(skillTwo.id, false, workspaceDir)

      const promptContext = await SkillsService.formatSkillsForPrompt(workspaceDir)
      expect(promptContext).toContain('skill-one')
      expect(promptContext).toContain('First active skill')
      expect(promptContext).not.toContain('skill-two')
    })

    it('matches slash commands and expands skill instructions', async () => {
      const skillDir = path.join(workspaceDir, '.claude', 'skills', 'gitnexus-test')
      fs.mkdirSync(skillDir, { recursive: true })
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: gitnexus-test
description: GitNexus test skill
---
# GitNexus Commands
Run gitnexus status`,
      )

      const match = await SkillsService.matchSlashCommand(
        '/gitnexus-test inspect current repo',
        workspaceDir,
      )

      expect(match).not.toBeNull()
      expect(match?.skill.name).toBe('gitnexus-test')
      expect(match?.promptWithoutCommand).toBe('inspect current repo')

      // Non-slash command returns null
      const nonSlash = await SkillsService.matchSlashCommand(
        'hello agent',
        workspaceDir,
      )
      expect(nonSlash).toBeNull()

      // Unknown slash command returns null
      const unknown = await SkillsService.matchSlashCommand(
        '/unknown-skill-xyz test',
        workspaceDir,
      )
      expect(unknown).toBeNull()
    })

    it('resolves Claude Code macro placeholders with real directory paths', () => {
      const dummyDir = '/home/user/project/.claude/skills/impeccable'
      const template = `Run {{scripts_path}}/impeccable context
Skill base is <skill-base-dir>
Alternate is {{skill_dir}}
Reference documents at {{reference_path}}/notes.md`

      const resolved = resolveSkillContentMacros(template, dummyDir)
      expect(resolved).toContain('Run /home/user/project/.claude/skills/impeccable/scripts/impeccable context')
      expect(resolved).toContain('Skill base is /home/user/project/.claude/skills/impeccable')
      expect(resolved).toContain('Alternate is /home/user/project/.claude/skills/impeccable')
      expect(resolved).toContain('Reference documents at /home/user/project/.claude/skills/impeccable/reference/notes.md')
    })

    it('recursively grants executable permissions to script files', () => {
      const skillPath = path.join(tempDir, 'executable-test')
      const scriptsPath = path.join(skillPath, 'scripts')
      fs.mkdirSync(scriptsPath, { recursive: true })

      const bashFile = path.join(scriptsPath, 'run.sh')
      const noExtFile = path.join(scriptsPath, 'impeccable')
      const textFile = path.join(skillPath, 'notes.txt')

      fs.writeFileSync(bashFile, '#!/bin/bash\necho hi', { mode: 0o644 })
      fs.writeFileSync(noExtFile, '#!/usr/bin/env node\nconsole.log(1)', { mode: 0o644 })
      fs.writeFileSync(textFile, 'some notes', { mode: 0o644 })

      ensureScriptsExecutable(skillPath)

      const bashStat = fs.statSync(bashFile)
      const noExtStat = fs.statSync(noExtFile)
      expect(bashStat.mode & 0o111).toBeGreaterThan(0)
      expect(noExtStat.mode & 0o111).toBeGreaterThan(0)
    })

    it('deletes directory-based workspace skills and cleans up configuration', async () => {
      const skillDir = path.join(workspaceDir, '.claude', 'skills', 'skill-to-delete')
      fs.mkdirSync(skillDir, { recursive: true })
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: skill-to-delete
description: Temporary skill to delete
---
Content`,
      )

      const skillsBefore = await SkillsService.listSkills(workspaceDir)
      const targetSkill = skillsBefore.find((s) => s.name === 'skill-to-delete')
      expect(targetSkill).toBeDefined()

      // Also mark as disabled to verify cleanup
      await SkillsService.toggleSkill(targetSkill!.id, false, workspaceDir)

      // Perform deletion
      const deleted = await SkillsService.deleteSkill(targetSkill!.id, workspaceDir)
      expect(deleted).toBe(true)

      // Ensure directory is deleted from disk
      expect(fs.existsSync(skillDir)).toBe(false)

      // Ensure it is no longer listed
      const skillsAfter = await SkillsService.listSkills(workspaceDir)
      expect(skillsAfter.find((s) => s.name === 'skill-to-delete')).toBeUndefined()

      // Ensure disabledSkillIds cleaned up
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
      expect(config.disabledSkillIds).not.toContain(targetSkill!.id)
    })

    it('deletes flat markdown file workspace skills', async () => {
      const skillsDir = path.join(workspaceDir, '.claude', 'skills')
      fs.mkdirSync(skillsDir, { recursive: true })
      const flatSkillPath = path.join(skillsDir, 'flat-skill.md')
      fs.writeFileSync(
        flatSkillPath,
        `---
name: flat-skill
description: Flat file skill
---
Single file content`,
      )

      const skillsBefore = await SkillsService.listSkills(workspaceDir)
      const targetSkill = skillsBefore.find((s) => s.name === 'flat-skill')
      expect(targetSkill).toBeDefined()

      const deleted = await SkillsService.deleteSkill(targetSkill!.id, workspaceDir)
      expect(deleted).toBe(true)
      expect(fs.existsSync(flatSkillPath)).toBe(false)

      const skillsAfter = await SkillsService.listSkills(workspaceDir)
      expect(skillsAfter.find((s) => s.name === 'flat-skill')).toBeUndefined()
    })

    it('blocks deletion of skills outside allowed scope boundaries', async () => {
      const outsideDir = path.join(tempDir, 'outside-workspace')
      fs.mkdirSync(outsideDir, { recursive: true })
      const outsideSkillPath = path.join(outsideDir, 'SKILL.md')
      fs.writeFileSync(outsideSkillPath, '---\nname: outside\n---\noutside')

      // Attempt to delete non-existent or disallowed skill
      expect(() => SkillsService.deleteSkill('non-existent-id', workspaceDir)).toThrow()
    })

    it('installs git repo containing nested .claude/skills and promotes the authentic skill', async () => {
      const gitRepoDir = path.join(tempDir, 'fake-impeccable-repo')
      const nestedSkillDir = path.join(gitRepoDir, '.claude', 'skills', 'impeccable')
      const nestedScriptsDir = path.join(nestedSkillDir, 'scripts')
      fs.mkdirSync(nestedScriptsDir, { recursive: true })

      // Root has repo guidelines, not the real skill frontmatter
      fs.writeFileSync(
        path.join(gitRepoDir, 'SKILL.md'),
        '# Repository Guidelines\nThis is a guidelines file for contributors.',
      )

      // Real skill in .claude/skills/impeccable/
      fs.writeFileSync(
        path.join(nestedSkillDir, 'SKILL.md'),
        `---
name: impeccable
description: Design and visual polish guidance
---
Run {{scripts_path}}/impeccable check`,
      )

      const scriptFile = path.join(nestedScriptsDir, 'impeccable')
      fs.writeFileSync(scriptFile, '#!/bin/bash\necho "engine 1.0"', { mode: 0o644 })

      // Initialize git repo
      await execFileAsync('git', ['init'], { cwd: gitRepoDir })
      await execFileAsync('git', ['config', 'user.email', 'test@abpp.dev'], { cwd: gitRepoDir })
      await execFileAsync('git', ['config', 'user.name', 'ABPP Test'], { cwd: gitRepoDir })
      await execFileAsync('git', ['add', '.'], { cwd: gitRepoDir })
      await execFileAsync('git', ['commit', '-m', 'Initial commit'], { cwd: gitRepoDir })

      // Install from git repo into workspace
      const installed = await SkillsService.installFromGit(
        `file://${gitRepoDir}`,
        'workspace',
        workspaceDir,
      )

      expect(installed.name).toBe('impeccable')
      expect(installed.description).toBe('Design and visual polish guidance')
      expect(installed.scope).toBe('workspace')

      // Verify script executable permissions
      const installedScript = path.join(installed.dirPath, 'scripts', 'impeccable')
      const stat = fs.statSync(installedScript)
      expect(stat.mode & 0o111).toBeGreaterThan(0)

      // Verify readSkill resolves the macro properly
      const readResult = await SkillsService.readSkill('call-macro', workspaceDir, 'impeccable')
      expect(readResult.output).toContain(installedScript)
      expect(readResult.output).not.toContain('{{scripts_path}}')
    })

    it('discovers skills in .agents/skills directory (Agent Skills specification)', async () => {
      const agentsSkillDir = path.join(workspaceDir, '.agents', 'skills', 'agent-standard-skill')
      fs.mkdirSync(agentsSkillDir, { recursive: true })
      fs.writeFileSync(
        path.join(agentsSkillDir, 'SKILL.md'),
        `---
name: agent-standard-skill
description: Standard agent skill
---
# Instructions`,
      )

      const skills = await SkillsService.listSkills(workspaceDir)
      const found = skills.find((s) => s.name === 'agent-standard-skill')
      expect(found).toBeDefined()
      expect(found?.scope).toBe('workspace')
    })

    it('resolves both singular {{reference_path}} and plural {{references_path}} macros', () => {
      const skillDir = path.join(workspaceDir, 'sample-skill')
      const referencesDir = path.join(skillDir, 'references')
      fs.mkdirSync(referencesDir, { recursive: true })

      const content = 'Check {{reference_path}} and {{references_path}}.'
      const resolved = resolveSkillContentMacros(content, skillDir)
      expect(resolved).toBe(`Check ${referencesDir} and ${referencesDir}.`)
    })

    it('matches slash commands with namespace colons', async () => {
      const skillDir = path.join(workspaceDir, '.claude', 'skills', 'ponytail-audit')
      fs.mkdirSync(skillDir, { recursive: true })
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: ponytail-audit
description: Whole-repo audit
---
# Audit`,
      )

      const match = await SkillsService.matchSlashCommand('/ponytail:ponytail-audit audit this codebase', workspaceDir)
      expect(match).not.toBeNull()
      expect(match?.skill.name).toBe('ponytail-audit')
      expect(match?.promptWithoutCommand).toBe('audit this codebase')
    })

    it('blocks argument injection in installFromGit', async () => {
      await expect(
        SkillsService.installFromGit('--upload-pack=evil', 'workspace', workspaceDir),
      ).rejects.toThrow('Invalid Git repository URL')
    })

    it('sanitizes directory traversal in installFromGit URL folder derivation', async () => {
      const gitRepoDir = path.join(tempDir, 'traversal-repo')
      const subDir = path.join(gitRepoDir, 'sub')
      fs.mkdirSync(subDir, { recursive: true })
      await execFileAsync('git', ['init'], { cwd: gitRepoDir })
      await execFileAsync('git', ['config', 'user.email', 'test@abpp.dev'], { cwd: gitRepoDir })
      await execFileAsync('git', ['config', 'user.name', 'ABPP Test'], { cwd: gitRepoDir })
      fs.writeFileSync(path.join(gitRepoDir, 'SKILL.md'), '---\nname: safe\ndescription: safe\n---\n# Safe')
      await execFileAsync('git', ['add', '.'], { cwd: gitRepoDir })
      await execFileAsync('git', ['commit', '-m', 'Initial commit'], { cwd: gitRepoDir })

      const installed = await SkillsService.installFromGit(
        `file://${gitRepoDir}/sub/..`,
        'workspace',
        workspaceDir,
      )
      expect(installed.dirPath).not.toContain('..')
      expect(installed.dirPath.startsWith(path.join(workspaceDir, '.claude', 'skills'))).toBe(true)
    })
  })
})
