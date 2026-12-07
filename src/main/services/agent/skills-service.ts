import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { shell } from 'electron'
import type { AgentSkill, SkillScope, SkillInstallRequest, ToolResult } from '@shared/types'
import { getStorageDir } from '../db/database'
import { discoverPlugins } from './hooks-service'

const execFileAsync = promisify(execFile)

interface SkillsConfigFile {
  disabledSkillIds?: string[]
}

function getSkillsConfigPath(): string {
  return path.join(getStorageDir(), 'skills-config.json')
}

function getDisabledSkillIds(): Set<string> {
  try {
    const file = getSkillsConfigPath()
    if (fs.existsSync(file)) {
      const parsed: SkillsConfigFile = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (Array.isArray(parsed.disabledSkillIds)) {
        return new Set(parsed.disabledSkillIds)
      }
    }
  } catch {
    // fallback to empty set
  }
  return new Set()
}

function saveDisabledSkillIds(disabledIds: Set<string>): void {
  const file = getSkillsConfigPath()
  const dir = path.dirname(file)
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }
  const data: SkillsConfigFile = { disabledSkillIds: Array.from(disabledIds) }
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8')
}

/**
 * Robust regex-based YAML frontmatter extractor (handles quotes, multiline, extra keys).
 */
export function parseSkillFrontmatter(
  rawContent: string,
  fallbackName: string,
): { name: string; description: string } {
  let name = fallbackName
  let description = ''

  const frontmatterMatch = rawContent.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (frontmatterMatch) {
    const yamlBody = frontmatterMatch[1]

    // Extract name:
    const nameMatch = yamlBody.match(/^name\s*:\s*(?:["'](.*?)["']|(.*))$/m)
    if (nameMatch) {
      const parsedName = (nameMatch[1] || nameMatch[2] || '').trim()
      if (parsedName) name = parsedName
    }

    // Extract description (supports multi-line folded/literal with > or |, quoted, or bare single-line):
    const multilineHeader = yamlBody.match(/^description\s*:\s*[>|][\-+]?\r?\n/m)
    if (multilineHeader && multilineHeader.index !== undefined) {
      const rest = yamlBody.slice(multilineHeader.index + multilineHeader[0].length)
      const lines = rest.split('\n')
      const descLines: string[] = []
      for (const line of lines) {
        if (/^\s+[^\s]/.test(line)) {
          descLines.push(line.trim())
        } else {
          break
        }
      }
      if (descLines.length > 0) {
        description = descLines.join(' ')
      }
    } else {
      const singleMatch = yamlBody.match(/^description\s*:\s*(?:["']([\s\S]*?)["']|(.*))$/m)
      if (singleMatch) {
        description = (singleMatch[1] || singleMatch[2] || '').trim()
      }
    }
  }

  // Fallback description from first markdown heading or line if missing in frontmatter
  if (!description) {
    const bodyWithoutFrontmatter = rawContent.replace(/^---\r?\n[\s\S]*?\r?\n---/, '').trim()
    const firstLine = bodyWithoutFrontmatter
      .split('\n')
      .map((l) => l.replace(/^[#\s\-*>]+/, '').trim())
      .find((l) => l.length > 0)
    if (firstLine) {
      description = firstLine.slice(0, 200)
    }
  }

  return { name, description }
}

/**
 * Replace Claude Code macro placeholders ({{scripts_path}}, <skill-base-dir>, {{skill_dir}}, {{reference_path}})
 * with actual directory paths.
 */
export function resolveSkillContentMacros(content: string, skillDirPath: string): string {
  const scriptsPath = path.join(skillDirPath, 'scripts')
  const referencePath = fs.existsSync(path.join(skillDirPath, 'references'))
    ? path.join(skillDirPath, 'references')
    : path.join(skillDirPath, 'reference')
  return content
    .replace(/\{\{scripts_path\}\}/g, scriptsPath)
    .replace(/<skill-base-dir>/g, skillDirPath)
    .replace(/\{\{skill_dir\}\}/g, skillDirPath)
    .replace(/\{\{reference_path\}\}/g, referencePath)
    .replace(/\{\{references_path\}\}/g, referencePath)
}

/**
 * Ensure script files in scripts/, bin/, tools/ and root script files have executable (+x) permissions.
 */
export function ensureScriptsExecutable(targetDir: string): void {
  try {
    if (!fs.existsSync(targetDir)) return

    const makeExecutable = (filePath: string) => {
      try {
        const stat = fs.statSync(filePath)
        if (stat.isFile()) {
          fs.chmodSync(filePath, stat.mode | 0o755)
        }
      } catch {}
    }

    const scriptSubdirs = ['scripts', 'bin', 'tools']
    for (const sub of scriptSubdirs) {
      const subPath = path.join(targetDir, sub)
      if (fs.existsSync(subPath) && fs.statSync(subPath).isDirectory()) {
        for (const file of fs.readdirSync(subPath)) {
          makeExecutable(path.join(subPath, file))
        }
      }
    }

    for (const file of fs.readdirSync(targetDir)) {
      const full = path.join(targetDir, file)
      if (fs.statSync(full).isFile() && /\.(sh|bash|mjs|py)$/i.test(file)) {
        makeExecutable(full)
      }
    }
  } catch {}
}

export class SkillsService {
  /**
   * Get target base directory for a given skill scope.
   */
  static getSkillsDirForScope(scope: SkillScope, workspacePath?: string): string {
    if (scope === 'workspace' && workspacePath) {
      return path.join(workspacePath, '.claude', 'skills')
    }
    if (scope === 'claude-global') {
      return path.join(os.homedir(), '.claude', 'skills')
    }
    return path.join(getStorageDir(), 'skills')
  }

  /**
   * Auto-discover all skills across workspace, Claude Code global, ABPPAgent storage, and plugin caches.
   */
  static listSkills(workspacePath?: string): AgentSkill[] {
    const disabledIds = getDisabledSkillIds()
    const skills: AgentSkill[] = []
    const seenNames = new Set<string>()

    const searchLocations: { dir: string; scope: SkillScope }[] = []

    // 1. Workspace skills (highest precedence)
    if (workspacePath && fs.existsSync(workspacePath)) {
      searchLocations.push(
        { dir: path.join(workspacePath, '.claude', 'skills'), scope: 'workspace' },
        { dir: path.join(workspacePath, '.agents', 'skills'), scope: 'workspace' },
        { dir: path.join(workspacePath, '.skills'), scope: 'workspace' },
        { dir: path.join(workspacePath, 'skills'), scope: 'workspace' },
      )
    }

    // 2. Global Claude Code & Agent skills (~/.claude/skills, ~/.agents/skills, ~/.gemini/config/skills)
    searchLocations.push(
      { dir: path.join(os.homedir(), '.claude', 'skills'), scope: 'claude-global' },
      { dir: path.join(os.homedir(), '.agents', 'skills'), scope: 'claude-global' },
      { dir: path.join(os.homedir(), '.gemini', 'config', 'skills'), scope: 'claude-global' },
    )

    // 3. ABPPAgent Global skills (<storageDir>/skills)
    searchLocations.push({
      dir: path.join(getStorageDir(), 'skills'),
      scope: 'app-global',
    })

    // 1. Scan standard declared directories (workspace, global .claude/skills, app storage skills)
    for (const { dir, scope } of searchLocations) {
      if (!fs.existsSync(dir)) continue

      try {
        const entries = fs.readdirSync(dir, { withFileTypes: true })
        for (const entry of entries) {
          const entryPath = path.join(dir, entry.name)

          if (entry.isDirectory()) {
            // Check for SKILL.md or skill.md
            const skillMdPath = path.join(entryPath, 'SKILL.md')
            const skillMdLowerPath = path.join(entryPath, 'skill.md')
            const targetFile = fs.existsSync(skillMdPath)
              ? skillMdPath
              : fs.existsSync(skillMdLowerPath)
              ? skillMdLowerPath
              : null

            if (targetFile) {
              const raw = fs.readFileSync(targetFile, 'utf8')
              const { name, description } = parseSkillFrontmatter(raw, entry.name)
              const lowerName = name.toLowerCase()

              if (!seenNames.has(lowerName)) {
                seenNames.add(lowerName)
                const id = `${scope}:${name}`
                const hasScripts =
                  fs.existsSync(path.join(entryPath, 'scripts')) ||
                  fs.existsSync(path.join(entryPath, 'data')) ||
                  fs.existsSync(path.join(entryPath, 'references'))

                skills.push({
                  id,
                  name,
                  description,
                  path: targetFile,
                  dirPath: entryPath,
                  scope,
                  enabled: !disabledIds.has(id),
                  hasScripts,
                })
              }
            }
          } else if (entry.isFile() && entry.name.endsWith('.md') && !entry.name.toLowerCase().startsWith('readme')) {
            // Flat .md skill in directory
            const raw = fs.readFileSync(entryPath, 'utf8')
            const base = entry.name.replace(/\.md$/i, '')
            const { name, description } = parseSkillFrontmatter(raw, base)
            const lowerName = name.toLowerCase()

            if (!seenNames.has(lowerName)) {
              seenNames.add(lowerName)
              const id = `${scope}:${name}`

              skills.push({
                id,
                name,
                description,
                path: entryPath,
                dirPath: dir,
                scope,
                enabled: !disabledIds.has(id),
                hasScripts: false,
              })
            }
          }
        }
      } catch {
        // ignore unreadable directory
      }
    }

    // 2. Discover skills packaged inside installed Claude plugins
    const discoveredPlugins = discoverPlugins(workspacePath, true)
    for (const plugin of discoveredPlugins) {
      // Check <pluginDir>/skills
      const pluginSkillsDir = path.join(plugin.dir, 'skills')
      if (fs.existsSync(pluginSkillsDir) && fs.statSync(pluginSkillsDir).isDirectory()) {
        try {
          for (const sub of fs.readdirSync(pluginSkillsDir)) {
            const skillDir = path.join(pluginSkillsDir, sub)
            if (!fs.statSync(skillDir).isDirectory()) continue
            const target = fs.existsSync(path.join(skillDir, 'SKILL.md'))
              ? path.join(skillDir, 'SKILL.md')
              : fs.existsSync(path.join(skillDir, 'skill.md'))
              ? path.join(skillDir, 'skill.md')
              : null
            if (target) {
              const raw = fs.readFileSync(target, 'utf8')
              const { name, description } = parseSkillFrontmatter(raw, sub)
              const lowerName = name.toLowerCase()
              if (!seenNames.has(lowerName)) {
                seenNames.add(lowerName)
                const id = `claude-plugin:${name}`
                skills.push({
                  id,
                  name,
                  description,
                  path: target,
                  dirPath: skillDir,
                  scope: 'claude-plugin',
                  enabled: !disabledIds.has(id),
                  hasScripts: fs.existsSync(path.join(skillDir, 'scripts')),
                })
              }
            }
          }
        } catch {}
      }

      // Check direct <pluginDir>/SKILL.md or skill.md
      const directTarget = fs.existsSync(path.join(plugin.dir, 'SKILL.md'))
        ? path.join(plugin.dir, 'SKILL.md')
        : fs.existsSync(path.join(plugin.dir, 'skill.md'))
        ? path.join(plugin.dir, 'skill.md')
        : null
      if (directTarget) {
        try {
          const raw = fs.readFileSync(directTarget, 'utf8')
          const { name, description } = parseSkillFrontmatter(raw, plugin.name)
          const lowerName = name.toLowerCase()
          if (!seenNames.has(lowerName)) {
            seenNames.add(lowerName)
            const id = `claude-plugin:${name}`
            skills.push({
              id,
              name,
              description,
              path: directTarget,
              dirPath: plugin.dir,
              scope: 'claude-plugin',
              enabled: !disabledIds.has(id),
              hasScripts: fs.existsSync(path.join(plugin.dir, 'scripts')),
            })
          }
        } catch {}
      }
    }

    return skills
  }

  /**
   * Get full unabridged content of a skill.
   */
  static getSkillContent(skillIdOrName: string, workspacePath?: string): string {
    const skills = this.listSkills(workspacePath)
    const skill = skills.find(
      (s) => s.id === skillIdOrName || s.name.toLowerCase() === skillIdOrName.toLowerCase(),
    )
    if (!skill || !fs.existsSync(skill.path)) {
      throw new Error(`Skill '${skillIdOrName}' not found.`)
    }
    const raw = fs.readFileSync(skill.path, 'utf8')
    return resolveSkillContentMacros(raw, skill.dirPath)
  }

  /**
   * Toggle a skill enabled/disabled.
   */
  static toggleSkill(skillId: string, enabled: boolean, workspacePath?: string): AgentSkill[] {
    const disabledIds = getDisabledSkillIds()
    if (enabled) {
      disabledIds.delete(skillId)
    } else {
      disabledIds.add(skillId)
    }
    saveDisabledSkillIds(disabledIds)
    return this.listSkills(workspacePath)
  }

  /**
   * Toggle all skills enabled/disabled.
   */
  static toggleAllSkills(enabled: boolean, workspacePath?: string): AgentSkill[] {
    const skills = this.listSkills(workspacePath)
    const disabledIds = getDisabledSkillIds()
    if (enabled) {
      disabledIds.clear()
    } else {
      for (const skill of skills) {
        disabledIds.add(skill.id)
      }
    }
    saveDisabledSkillIds(disabledIds)
    return this.listSkills(workspacePath)
  }

  /**
   * Format all enabled skills for system prompt catalog injection.
   */
  static formatSkillsForPrompt(workspacePath?: string): string {
    const enabledSkills = this.listSkills(workspacePath).filter((s) => s.enabled)
    if (enabledSkills.length === 0) return ''

    const lines = [
      '## Available Skills',
      'You have access to specialized skills that provide expert instructions and workflows for specific tasks:',
    ]

    for (const skill of enabledSkills) {
      const desc = skill.description ? `: ${skill.description}` : ''
      lines.push(`- **${skill.name}**${desc} (path: \`${skill.path}\`)`)
    }

    lines.push('')
    lines.push(
      'To inspect and use any skill, invoke the `read_skill` tool with the skill\'s name (or read its instructions using `read_file`).',
    )
    lines.push(
      'When executing scripts provided by a skill (e.g. {{scripts_path}}/script.sh or scripts/*.py), invoke them using the `run_command` tool with the script\'s resolved absolute path.',
    )

    return lines.join('\n')
  }

  /**
   * Safe tool execution for `read_skill`.
   */
  static readSkill(callId: string, workspacePath: string, rawSkillName: string): ToolResult {
    const cleanName = (rawSkillName || '').trim()
    const lower = cleanName.toLowerCase()
    const isListRequest =
      !cleanName ||
      lower === 'list' ||
      lower === 'all' ||
      lower === 'help' ||
      lower === '*' ||
      lower === 'skills'

    if (isListRequest) {
      const formattedSkills = this.formatSkillsForPrompt(workspacePath)
      return {
        toolCallId: callId,
        name: 'read_skill',
        output: `${formattedSkills}\n\nTo inspect and read a specific skill's instructions, invoke read_skill with: {"Name": "<skill_name>"}`,
        isError: false,
      }
    }

    const skills = this.listSkills(workspacePath)
    const match = skills.find(
      (s) => s.name.toLowerCase() === cleanName.toLowerCase() || s.id.toLowerCase() === cleanName.toLowerCase(),
    )

    if (!match) {
      const available = skills.map((s) => s.name).join(', ')
      return {
        toolCallId: callId,
        name: 'read_skill',
        output: `Skill "${cleanName}" not found. Available skills: ${available || 'none'}`,
        isError: true,
      }
    }

    try {
      const raw = fs.readFileSync(match.path, 'utf8')
      const content = resolveSkillContentMacros(raw, match.dirPath)
      return {
        toolCallId: callId,
        name: 'read_skill',
        output: `### Skill: ${match.name} (${match.scope})\nLocation: ${match.path}\nSkill Directory: ${match.dirPath}\n\n${content}`,
        isError: false,
      }
    } catch (err: any) {
      return {
        toolCallId: callId,
        name: 'read_skill',
        output: `Failed to read skill at ${match.path}: ${err.message}`,
        isError: true,
      }
    }
  }

  /**
   * Install a skill via Git clone.
   */
  /**
   * Install a skill via Git clone with smart repository structure inspection.
   */
  static async installFromGit(
    gitUrl: string,
    targetScope: 'app-global' | 'workspace',
    workspacePath?: string,
  ): Promise<AgentSkill> {
    const cleanUrl = gitUrl.trim()
    if (!cleanUrl) throw new Error('Git repository URL is required.')
    if (cleanUrl.startsWith('-')) {
      throw new Error('Invalid Git repository URL: URL cannot start with a hyphen.')
    }

    const baseDir = this.getSkillsDirForScope(targetScope, workspacePath)
    if (!fs.existsSync(baseDir)) {
      fs.mkdirSync(baseDir, { recursive: true })
    }

    // Derive folder name from URL (e.g. https://github.com/foo/bar.git -> bar)
    let folderName = path.basename(cleanUrl).replace(/\.git$/i, '').trim().replace(/[^a-zA-Z0-9_\-]/g, '')
    if (!folderName) {
      folderName = `skill-${Date.now()}`
    }

    // Temporary staging directory for clone inspection
    const stagingDir = path.join(
      os.tmpdir(),
      `abpp-git-clone-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    )
    if (fs.existsSync(stagingDir)) {
      fs.rmSync(stagingDir, { recursive: true, force: true })
    }

    try {
      await execFileAsync('git', ['clone', '--depth', '1', '--', cleanUrl, stagingDir], { timeout: 45_000 })
    } catch (err: any) {
      try {
        if (fs.existsSync(stagingDir)) fs.rmSync(stagingDir, { recursive: true, force: true })
      } catch {}
      throw new Error(`Git clone failed: ${err.message}`)
    }

    try {
      // Inspect stagingDir for authentic skill directory
      const candidateDirs: string[] = []

      // 1. Check for .claude/skills/*
      const claudeSkills = path.join(stagingDir, '.claude', 'skills')
      if (fs.existsSync(claudeSkills) && fs.statSync(claudeSkills).isDirectory()) {
        for (const sub of fs.readdirSync(claudeSkills)) {
          const p = path.join(claudeSkills, sub)
          if (
            fs.statSync(p).isDirectory() &&
            (fs.existsSync(path.join(p, 'SKILL.md')) || fs.existsSync(path.join(p, 'skill.md')))
          ) {
            candidateDirs.push(p)
          }
        }
      }

      // 2. Check for skills/* or .skills/*
      for (const subDirName of ['skills', '.skills']) {
        const p = path.join(stagingDir, subDirName)
        if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
          for (const sub of fs.readdirSync(p)) {
            const subP = path.join(p, sub)
            if (
              fs.statSync(subP).isDirectory() &&
              (fs.existsSync(path.join(subP, 'SKILL.md')) || fs.existsSync(path.join(subP, 'skill.md')))
            ) {
              candidateDirs.push(subP)
            }
          }
        }
      }

      // 3. Check for skill/ folder (with SKILL.md or SKILL.src.md)
      const skillFolder = path.join(stagingDir, 'skill')
      if (fs.existsSync(skillFolder) && fs.statSync(skillFolder).isDirectory()) {
        if (
          fs.existsSync(path.join(skillFolder, 'SKILL.md')) ||
          fs.existsSync(path.join(skillFolder, 'SKILL.src.md')) ||
          fs.existsSync(path.join(skillFolder, 'skill.md'))
        ) {
          candidateDirs.push(skillFolder)
        }
      }

      // Determine chosen source directory
      let chosenSourceDir: string = stagingDir

      if (candidateDirs.length > 0) {
        // Look for candidate matching folderName (e.g. impeccable), else first candidate
        const exactMatch = candidateDirs.find((c) => path.basename(c).toLowerCase() === folderName.toLowerCase())
        chosenSourceDir = exactMatch || candidateDirs[0]
      }

      // Ensure chosen source has SKILL.md
      const skillMd = path.join(chosenSourceDir, 'SKILL.md')
      const skillMdLower = path.join(chosenSourceDir, 'skill.md')
      const skillSrcMd = path.join(chosenSourceDir, 'SKILL.src.md')

      if (!fs.existsSync(skillMd) && !fs.existsSync(skillMdLower)) {
        if (fs.existsSync(skillSrcMd)) {
          fs.copyFileSync(skillSrcMd, skillMd)
        } else {
          const mdFiles = fs.readdirSync(chosenSourceDir).filter((f) => f.endsWith('.md'))
          if (mdFiles.length > 0) {
            fs.copyFileSync(path.join(chosenSourceDir, mdFiles[0]), skillMd)
          } else {
            const starter = `---\nname: ${folderName}\ndescription: Custom skill cloned from ${cleanUrl}\n---\n\n# ${folderName}\n`
            fs.writeFileSync(skillMd, starter, 'utf8')
          }
        }
      }

      // Update folderName if chosen from a named sub-skill (excluding generic 'skill')
      if (chosenSourceDir !== stagingDir && path.basename(chosenSourceDir) !== 'skill') {
        const candidateName = path.basename(chosenSourceDir).replace(/[^a-zA-Z0-9_\-]/g, '')
        if (candidateName) folderName = candidateName
      }

      const targetDir = path.join(baseDir, folderName)
      if (fs.existsSync(targetDir)) {
        fs.rmSync(targetDir, { recursive: true, force: true })
      }

      fs.cpSync(chosenSourceDir, targetDir, { recursive: true })

      // Copy sibling reference/references or scripts/ if chosenSourceDir was an inner sub-skill missing them
      if (chosenSourceDir !== stagingDir) {
        for (const sub of ['reference', 'references']) {
          const refDir = path.join(targetDir, sub)
          if (!fs.existsSync(refDir)) {
            const stagingRef = path.join(stagingDir, sub)
            if (fs.existsSync(stagingRef)) {
              fs.cpSync(stagingRef, refDir, { recursive: true })
            }
          }
        }
      }

      // Ensure scripts in targetDir have +x permissions
      ensureScriptsExecutable(targetDir)

      const allSkills = this.listSkills(workspacePath)
      const installed = allSkills.find(
        (s) =>
          s.dirPath === targetDir ||
          s.path.startsWith(targetDir) ||
          s.name.toLowerCase() === folderName.toLowerCase(),
      )
      if (!installed) {
        throw new Error(`Skill was cloned to ${targetDir} but could not be indexed.`)
      }
      return installed
    } finally {
      try {
        if (fs.existsSync(stagingDir)) {
          fs.rmSync(stagingDir, { recursive: true, force: true })
        }
      } catch {}
    }
  }

  /**
   * Install a skill from a local folder or markdown file.
   */
  static async installFromLocalPath(
    sourcePath: string,
    targetScope: 'app-global' | 'workspace',
    workspacePath?: string,
  ): Promise<AgentSkill> {
    const cleanPath = path.resolve(sourcePath.trim())
    if (!fs.existsSync(cleanPath)) {
      throw new Error(`Source path not found: ${cleanPath}`)
    }

    const baseDir = this.getSkillsDirForScope(targetScope, workspacePath)
    if (!fs.existsSync(baseDir)) {
      fs.mkdirSync(baseDir, { recursive: true })
    }

    const stat = fs.statSync(cleanPath)
    let targetDir: string

    if (stat.isDirectory()) {
      const folderName = path.basename(cleanPath)
      targetDir = path.join(baseDir, folderName)
      if (fs.existsSync(targetDir)) {
        fs.rmSync(targetDir, { recursive: true, force: true })
      }
      fs.cpSync(cleanPath, targetDir, { recursive: true })
    } else if (stat.isFile()) {
      const baseName = path.basename(cleanPath).replace(/\.md$/i, '')
      targetDir = path.join(baseDir, baseName)
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true })
      }
      fs.copyFileSync(cleanPath, path.join(targetDir, 'SKILL.md'))
    } else {
      throw new Error('Unsupported source path type.')
    }

    ensureScriptsExecutable(targetDir)

    const allSkills = this.listSkills(workspacePath)
    const installed = allSkills.find((s) => s.dirPath === targetDir || s.path.startsWith(targetDir))
    if (!installed) {
      throw new Error(`Skill was copied to ${targetDir} but could not be indexed.`)
    }
    return installed
  }

  /**
   * Create a new blank skill from name and description.
   */
  static createNewSkill(
    name: string,
    description: string,
    targetScope: 'app-global' | 'workspace',
    workspacePath?: string,
  ): AgentSkill {
    const cleanName = name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-')
    if (!cleanName) throw new Error('Skill name is required.')

    const baseDir = this.getSkillsDirForScope(targetScope, workspacePath)
    const targetDir = path.join(baseDir, cleanName)
    if (fs.existsSync(targetDir)) {
      throw new Error(`A skill with folder name "${cleanName}" already exists.`)
    }

    fs.mkdirSync(targetDir, { recursive: true })
    const skillMdPath = path.join(targetDir, 'SKILL.md')
    const template = `---
name: ${cleanName}
description: "${description.trim().replace(/"/g, '\\"') || 'Skill description'}"
---

# ${name.trim()}

Instructions and guidelines for this skill...
`
    fs.writeFileSync(skillMdPath, template, 'utf8')

    const allSkills = this.listSkills(workspacePath)
    const created = allSkills.find((s) => s.dirPath === targetDir)
    if (!created) {
      throw new Error(`Skill created at ${targetDir} but could not be indexed.`)
    }
    return created
  }

  /**
   * Delete an installed skill directory or flat markdown file.
   */
  static deleteSkill(skillId: string, workspacePath?: string): boolean {
    const skills = this.listSkills(workspacePath)
    const skill = skills.find((s) => s.id === skillId)
    if (!skill) {
      throw new Error(`Skill "${skillId}" not found.`)
    }

    const appGlobalDir = path.resolve(getStorageDir(), 'skills')
    const validWorkspaceDirs = workspacePath
      ? [
          path.resolve(workspacePath, '.claude', 'skills'),
          path.resolve(workspacePath, '.agents', 'skills'),
          path.resolve(workspacePath, '.skills'),
          path.resolve(workspacePath, 'skills'),
        ]
      : []

    const allowedContainerDirs = [appGlobalDir, ...validWorkspaceDirs]
    const resolvedDir = path.resolve(skill.dirPath)
    const isContainerDir = allowedContainerDirs.some((c) => c === resolvedDir)

    if (isContainerDir) {
      // 1. Flat file skill located directly in a container directory: delete only the file
      const resolvedFile = path.resolve(skill.path)
      const isInsideContainer = allowedContainerDirs.some(
        (c) => resolvedFile.startsWith(c + path.sep) && path.dirname(resolvedFile) === c,
      )
      if (!isInsideContainer) {
        throw new Error('Only skills installed in ABPPAgent storage or local workspace can be deleted via app UI.')
      }
      if (fs.existsSync(resolvedFile)) {
        fs.unlinkSync(resolvedFile)
      }
    } else {
      // 2. Directory skill: must be a subfolder strictly inside an allowed container directory
      const isInsideContainer = allowedContainerDirs.some((c) => resolvedDir.startsWith(c + path.sep))
      if (!isInsideContainer) {
        throw new Error('Only skills installed in ABPPAgent storage or local workspace can be deleted via app UI.')
      }
      if (fs.existsSync(resolvedDir)) {
        fs.rmSync(resolvedDir, { recursive: true, force: true })
      }
    }

    // Clean up disabled state if this skill was disabled
    try {
      const disabledIds = getDisabledSkillIds()
      if (disabledIds.has(skillId)) {
        disabledIds.delete(skillId)
        saveDisabledSkillIds(disabledIds)
      }
    } catch {}

    return true
  }

  /**
   * Open the skills directory in the system file manager.
   */
  static async openSkillsFolder(scope: SkillScope, workspacePath?: string): Promise<boolean> {
    const dir = this.getSkillsDirForScope(scope, workspacePath)
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true })
    }
    const result = await shell.openPath(dir)
    return result === ''
  }

  /**
   * Check if a user prompt begins with a slash command matching an enabled skill.
   * If so, returns the skill and remaining user prompt.
   */
  static matchSlashCommand(
    userText: string,
    workspacePath?: string,
  ): { skill: AgentSkill; promptWithoutCommand: string } | null {
    const trimmed = userText.trim()
    if (!trimmed.startsWith('/')) return null

    const firstWordMatch = trimmed.match(/^\/([a-zA-Z0-9_\-.:]+)(?:\s+([\s\S]*))?$/)
    if (!firstWordMatch) return null

    const commandName = firstWordMatch[1].toLowerCase()
    const remaining = (firstWordMatch[2] || '').trim()

    const skills = this.listSkills(workspacePath).filter((s) => s.enabled)
    const match = skills.find(
      (s) =>
        s.name.toLowerCase() === commandName ||
        s.id.toLowerCase() === commandName ||
        (commandName.includes(':') && s.name.toLowerCase() === commandName.split(':').slice(1).join(':')),
    )

    if (match) {
      return { skill: match, promptWithoutCommand: remaining }
    }
    return null
  }
}
