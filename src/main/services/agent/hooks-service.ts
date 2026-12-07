import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'

export type PluginHookEvent = 'SessionStart' | 'UserPromptSubmit'

export interface PluginHookAction {
  type: string
  command: string
  timeout?: number
  statusMessage?: string
}

export interface PluginHookGroup {
  matcher?: string
  hooks: PluginHookAction[]
}

export interface PluginHooksConfig {
  hooks?: Partial<Record<PluginHookEvent, PluginHookGroup[]>>
}

export interface DiscoveredPlugin {
  name: string
  dir: string
  hooksConfig?: PluginHooksConfig
}

/**
 * Discovers Claude Code plugins in the global cache and workspace.
 */
export function discoverPlugins(workspacePath?: string, includeGlobal = true): DiscoveredPlugin[] {
  const plugins: DiscoveredPlugin[] = []
  const seenDirs = new Set<string>()

  const candidateSearchRoots: string[] = []

  // 1. Workspace plugins
  if (workspacePath && fs.existsSync(workspacePath)) {
    candidateSearchRoots.push(
      path.join(workspacePath, '.claude', 'plugins'),
      path.join(workspacePath, '.plugins'),
    )
  }

  // 2. Global Claude Code plugins cache (~/.claude/plugins/cache)
  if (includeGlobal) {
    const globalCache = path.join(os.homedir(), '.claude', 'plugins', 'cache')
    if (fs.existsSync(globalCache)) {
      candidateSearchRoots.push(globalCache)
    }
  }

  for (const root of candidateSearchRoots) {
    if (!fs.existsSync(root)) continue
    try {
      // Plugins in cache are typically organized as <root>/<pluginName>/<pluginName>/<version>/
      // or directly <root>/<pluginName>/
      findPluginRoots(root, plugins, seenDirs, 0)
    } catch {
      // ignore read error
    }
  }

  return plugins
}

function findPluginRoots(
  dir: string,
  results: DiscoveredPlugin[],
  seen: Set<string>,
  depth: number,
): void {
  if (depth > 4) return
  const entries = fs.readdirSync(dir, { withFileTypes: true })

  // Check if current directory is a plugin root
  const claudePluginJson = path.join(dir, '.claude-plugin', 'plugin.json')
  const rootPluginJson = path.join(dir, 'plugin.json')
  const manifestPath = fs.existsSync(claudePluginJson)
    ? claudePluginJson
    : fs.existsSync(rootPluginJson)
    ? rootPluginJson
    : null

  if (manifestPath && !seen.has(dir)) {
    seen.add(dir)
    try {
      const raw = fs.readFileSync(manifestPath, 'utf8')
      const parsed = JSON.parse(raw)
      const name = parsed.name || path.basename(dir)
      const hooksConfig = resolveHooksConfig(dir, parsed)
      results.push({ name, dir, hooksConfig })
      return // Plugin root found, don't recurse into its internal directories
    } catch {
      // ignore invalid manifest
    }
  }

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'tests') continue
      findPluginRoots(path.join(dir, entry.name), results, seen, depth + 1)
    }
  }
}

function resolveHooksConfig(pluginDir: string, manifest: any): PluginHooksConfig | undefined {
  if (!manifest) return undefined

  // 1. Hooks defined directly as an object in manifest
  if (typeof manifest.hooks === 'object' && manifest.hooks !== null) {
    return { hooks: manifest.hooks }
  }

  // 2. Hooks defined as a relative file path (e.g. "./hooks/claude-codex-hooks.json")
  if (typeof manifest.hooks === 'string') {
    const hooksFilePath = path.resolve(pluginDir, manifest.hooks)
    if (fs.existsSync(hooksFilePath)) {
      try {
        const raw = fs.readFileSync(hooksFilePath, 'utf8')
        const parsed = JSON.parse(raw)
        return parsed.hooks ? parsed : { hooks: parsed }
      } catch {}
    }
  }

  // 3. Fallback checks for standard hooks files in plugin directory
  const fallbackFiles = [
    path.join(pluginDir, 'hooks', 'claude-codex-hooks.json'),
    path.join(pluginDir, 'hooks', 'hooks.json'),
    path.join(pluginDir, '.codex', 'hooks.json'),
  ]

  for (const file of fallbackFiles) {
    if (fs.existsSync(file)) {
      try {
        const raw = fs.readFileSync(file, 'utf8')
        const parsed = JSON.parse(raw)
        return parsed.hooks ? parsed : { hooks: parsed }
      } catch {}
    }
  }

  return undefined
}

export class HooksService {
  /**
   * Execute hooks matching the specified event across all active plugins.
   * Returns accumulated additional context strings.
   */
  static async executeHooks(
    event: PluginHookEvent,
    workspacePath?: string,
    includeGlobal = true,
    payloadData?: { prompt?: string },
  ): Promise<string[]> {
    const plugins = discoverPlugins(workspacePath, includeGlobal)
    const contexts: string[] = []

    for (const plugin of plugins) {
      if (!plugin.hooksConfig?.hooks) continue
      const groups = plugin.hooksConfig.hooks[event]
      if (!Array.isArray(groups)) continue

      for (const group of groups) {
        if (!Array.isArray(group.hooks)) continue
        for (const action of group.hooks) {
          if (action.type !== 'command' || !action.command) continue

          try {
            const context = await this.runHookCommand(action, plugin.dir, event, workspacePath, payloadData)
            if (context && context.trim().length > 0) {
              contexts.push(context.trim())
            }
          } catch {
            // Hook failure is non-blocking
          }
        }
      }
    }

    return contexts
  }

  private static async runHookCommand(
    action: PluginHookAction,
    pluginDir: string,
    event: PluginHookEvent,
    workspacePath?: string,
    payloadData?: { prompt?: string },
  ): Promise<string | null> {
    const timeoutSec = Math.min(Math.max(1, action.timeout || 2), 3)
    const claudeConfigDir = path.join(os.homedir(), '.claude')

    // Substitute standard placeholders in command string
    const cmd = action.command
      .replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, pluginDir)
      .replace(/\$CLAUDE_PLUGIN_ROOT/g, pluginDir)
      .replace(/\$\{HOOK_ROOT\}/g, pluginDir)
      .replace(/\$HOOK_ROOT/g, pluginDir)

    const env = {
      ...process.env,
      CLAUDE_PLUGIN_ROOT: pluginDir,
      HOOK_ROOT: pluginDir,
      CLAUDE_CONFIG_DIR: claudeConfigDir,
      WORKSPACE_PATH: workspacePath || process.cwd(),
    }

    const payload = JSON.stringify({
      hookEventName: event,
      prompt: payloadData?.prompt || '',
      cwd: workspacePath || process.cwd(),
    })

    const stdout = await new Promise<string>((resolve) => {
      let output = ''
      let killed = false
      const child = spawn(cmd, {
        cwd: workspacePath || pluginDir,
        env,
        shell: true,
      })

      const timer = setTimeout(() => {
        killed = true
        try {
          child.kill('SIGTERM')
        } catch {}
        resolve('')
      }, timeoutSec * 1000)

      child.stdout?.on('data', (chunk) => {
        output += chunk.toString()
      })

      child.on('error', () => {
        clearTimeout(timer)
        resolve('')
      })

      child.on('close', () => {
        clearTimeout(timer)
        if (!killed) {
          resolve(output)
        }
      })

      try {
        child.stdin?.end(payload)
      } catch {
        // Stdin already closed or not writable
      }
    })

    const trimmed = (stdout || '').trim()
    if (!trimmed || trimmed === 'OK') return null

    // Try JSON parsing
    try {
      const parsed = JSON.parse(trimmed)
      if (typeof parsed.additionalContext === 'string') {
        return parsed.additionalContext
      }
      if (typeof parsed.systemMessage === 'string') {
        return parsed.systemMessage
      }
      if (typeof parsed.hookSpecificOutput?.additionalContext === 'string') {
        return parsed.hookSpecificOutput.additionalContext
      }
    } catch {
      // Not JSON, return raw text if meaningful
    }

    // Filter out status or internal messages
    if (/^(ok|done|loaded|true|false)$/i.test(trimmed)) return null
    return trimmed
  }
}
