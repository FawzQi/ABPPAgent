import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { buildGrepArgs } from './grep-args'
import { clipboard } from 'electron'
import type { CustomToolsConfig, ToolResult } from '@shared/types'
import { getAvailableToolsList } from '../agent/prompt'
import { SkillsService } from '../agent/skills-service'
import { getExtendedEnv } from './env'

export { getExtendedEnv } from './env'

function runCliCommand(cwd: string, cmd: string, args: string[], timeoutMs: number = 30000): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      env: getExtendedEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    let completed = false
    const MAX_BUFFER = 2 * 1024 * 1024

    const timer = setTimeout(() => {
      if (!completed) {
        completed = true
        child.kill('SIGKILL')
        resolve({ stdout, stderr: `${stderr}\nCommand timed out after ${timeoutMs / 1000}s`, exitCode: 124 })
      }
    }, timeoutMs)

    child.stdout?.on('data', (d) => {
      if (stdout.length < MAX_BUFFER) {
        stdout += String(d)
      }
    })
    child.stderr?.on('data', (d) => {
      if (stderr.length < MAX_BUFFER) {
        stderr += String(d)
      }
    })
    child.on('error', (err) => {
      if (!completed) {
        completed = true
        clearTimeout(timer)
        resolve({ stdout, stderr: err.message, exitCode: 1 })
      }
    })
    child.on('close', (code) => {
      if (!completed) {
        completed = true
        clearTimeout(timer)
        resolve({ stdout, stderr, exitCode: code ?? 0 })
      }
    })
  })
}

export class CustomToolsService {
  /**
   * Reads an entire file without pagination or line numbering.
   */
  static readFileFull(toolCallId: string, filePath: string): ToolResult {
    try {
      if (!fs.existsSync(filePath)) {
        return {
          toolCallId,
          name: 'read_file_full',
          output: `Error: File not found: ${filePath}`,
          isError: true,
        }
      }
      const stats = fs.statSync(filePath)
      if (stats.isDirectory()) {
        return {
          toolCallId,
          name: 'read_file_full',
          output: `Error: Path is a directory, not a file: ${filePath}`,
          isError: true,
        }
      }
      // Warn if huge (> 2MB)
      if (stats.size > 2 * 1024 * 1024) {
        return {
          toolCallId,
          name: 'read_file_full',
          output: `Error: File is too large to read in full (${(stats.size / 1024 / 1024).toFixed(2)} MB). Please use read_file with line ranges instead.`,
          isError: true,
        }
      }

      const content = fs.readFileSync(filePath, 'utf-8')
      return {
        toolCallId,
        name: 'read_file_full',
        output: content,
        isError: false,
      }
    } catch (err: any) {
      return {
        toolCallId,
        name: 'read_file_full',
        output: `Error reading file: ${err.message}`,
        isError: true,
      }
    }
  }

  /**
   * Copies the whole file to system clipboard and delivers full formatted representation to chat context.
   */
  static copyFileToChat(toolCallId: string, filePath: string): ToolResult {
    try {
      if (!fs.existsSync(filePath)) {
        return {
          toolCallId,
          name: 'copy_file_to_chat',
          output: `Error: File not found: ${filePath}`,
          isError: true,
        }
      }
      const stats = fs.statSync(filePath)
      if (stats.isDirectory()) {
        return {
          toolCallId,
          name: 'copy_file_to_chat',
          output: `Error: Path is a directory: ${filePath}`,
          isError: true,
        }
      }

      const content = fs.readFileSync(filePath, 'utf-8')
      const formatted = `=== FILE START: ${filePath} ===\n${content}\n=== FILE END: ${filePath} ===`

      try {
        clipboard.writeText(formatted)
      } catch {
        // clipboard write optional fallback
      }

      return {
        toolCallId,
        name: 'copy_file_to_chat',
        output: `Successfully loaded whole file into chat context and clipboard (${content.length} characters):\n\n${formatted}`,
        isError: false,
      }
    } catch (err: any) {
      return {
        toolCallId,
        name: 'copy_file_to_chat',
        output: `Error copying file to chat: ${err.message}`,
        isError: true,
      }
    }
  }

  /**
   * Runs gitnexus query in the workspace.
   */
  static async gitnexusQuery(toolCallId: string, workspacePath: string, query: string): Promise<ToolResult> {
    const res = await runCliCommand(workspacePath, 'gitnexus', ['query', query])
    const output = (res.stdout + (res.stderr ? `\nSTDERR:\n${res.stderr}` : '')).trim()
    return {
      toolCallId,
      name: 'gitnexus_query',
      output: output || '(No output returned from gitnexus query)',
      isError: res.exitCode !== 0,
      exitCode: res.exitCode,
    }
  }

  /**
   * Runs gitnexus context in the workspace.
   */
  static async gitnexusContext(toolCallId: string, workspacePath: string, target: string): Promise<ToolResult> {
    const res = await runCliCommand(workspacePath, 'gitnexus', ['context', target])
    const output = (res.stdout + (res.stderr ? `\nSTDERR:\n${res.stderr}` : '')).trim()
    return {
      toolCallId,
      name: 'gitnexus_context',
      output: output || '(No output returned from gitnexus context)',
      isError: res.exitCode !== 0,
      exitCode: res.exitCode,
    }
  }

  /**
   * Runs fast grep search in the workspace with automatic vendor exclusions and safety output limits.
   */
  static async grepSearch(
    toolCallId: string,
    workspacePath: string,
    query: string,
    targetPath?: string,
    options: { glob?: string; context?: number; maxResults?: number } = {},
  ): Promise<ToolResult> {
    const searchTarget = targetPath || '.'
    const args = buildGrepArgs(query, searchTarget, {
      glob: options.glob,
      context: options.context,
    })

    const res = await runCliCommand(workspacePath, 'grep', args)
    const rawOutput = (res.stdout + (res.stderr ? `\nSTDERR:\n${res.stderr}` : '')).trim()

    if (!rawOutput) {
      return {
        toolCallId,
        name: 'grep_search',
        output: '(No matches found)',
        isError: res.exitCode > 1,
        exitCode: res.exitCode,
      }
    }

    const MAX_LINES =
      options.maxResults && Number.isFinite(options.maxResults)
        ? Math.max(1, Math.min(500, Math.floor(options.maxResults)))
        : 100
    const MAX_BYTES = 64 * 1024
    const lines = rawOutput.split('\n')
    let truncated = false

    let outputLines = lines
    if (lines.length > MAX_LINES) {
      outputLines = lines.slice(0, MAX_LINES)
      truncated = true
    }

    let output = outputLines.join('\n')
    if (output.length > MAX_BYTES) {
      output = output.slice(0, MAX_BYTES)
      truncated = true
    }

    if (truncated) {
      output += `\n\n[Warning: Output truncated at ${MAX_LINES} matches / 64KB to prevent context window overflow. Refine your query or specify a subfolder Path.]`
    }

    return {
      toolCallId,
      name: 'grep_search',
      output,
      isError: res.exitCode > 1, // grep returns 1 for no matches, which is not a failure
      exitCode: res.exitCode,
      truncated,
      hint: truncated ? 'Narrow the query, add a Glob, or set a smaller Path.' : undefined,
    }
  }

  static checkCapabilities(
    toolCallId: string,
    workspacePath: string,
    customTools?: CustomToolsConfig,
  ): ToolResult {
    const tools = getAvailableToolsList(customTools)
    const skills = SkillsService.listSkills(workspacePath)

    const sections: string[] = []
    sections.push(`## Workspace Directory\n${workspacePath}`)

    sections.push(`## Active Tools & Schemas (${tools.length} available)\n\n${tools.join('\n\n')}`)

    if (skills.length > 0) {
      const skillsFormatted = skills
        .map((s) => `- **${s.name}** (${s.scope}): ${s.description || 'No description'} (path: \`${s.path}\`)`)
        .join('\n')
      sections.push(
        `## Discovered Skills (${skills.length} available)\n\n${skillsFormatted}\n\nTo view complete instructions for any skill, invoke \`read_skill\` with: {"Name": "<skill_name>"}`,
      )
    } else {
      sections.push('## Discovered Skills\n\nNo skills discovered in workspace or global paths.')
    }

    return {
      toolCallId,
      name: 'check_capabilities',
      output: sections.join('\n\n'),
      isError: false,
    }
  }
}
