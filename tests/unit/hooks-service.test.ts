import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { HooksService, discoverPlugins } from '../../src/main/services/agent/hooks-service'

describe('HooksService & Plugin Lifecycle Hooks', () => {
  let tempDir: string

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-hooks-test-'))
  })

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true })
    } catch {}
  })

  it('discovers plugins from manifest and runs SessionStart hook', async () => {
    const pluginDir = path.join(tempDir, '.claude', 'plugins', 'sample-plugin')
    fs.mkdirSync(pluginDir, { recursive: true })

    const manifest = {
      name: 'sample-plugin',
      version: '1.0.0',
      hooks: {
        SessionStart: [
          {
            hooks: [
              {
                type: 'command',
                command: 'node -e "console.log(JSON.stringify({ additionalContext: \'Hello from sample hook!\' }))"',
                timeout: 5,
              },
            ],
          },
        ],
      },
    }

    fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify(manifest), 'utf8')

    const plugins = discoverPlugins(tempDir, false)
    expect(plugins.some((p) => p.name === 'sample-plugin')).toBe(true)

    const contexts = await HooksService.executeHooks('SessionStart', tempDir, false)
    expect(contexts).toContain('Hello from sample hook!')
  })

  it('runs UserPromptSubmit hook and captures plain text output', async () => {
    const pluginDir = path.join(tempDir, '.claude', 'plugins', 'text-plugin')
    fs.mkdirSync(pluginDir, { recursive: true })

    const manifest = {
      name: 'text-plugin',
      hooks: {
        UserPromptSubmit: [
          {
            hooks: [
              {
                type: 'command',
                command: 'node -e "console.log(\'Plain text prompt enhancement\')"',
              },
            ],
          },
        ],
      },
    }

    fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify(manifest), 'utf8')

    const contexts = await HooksService.executeHooks('UserPromptSubmit', tempDir, false)
    expect(contexts).toContain('Plain text prompt enhancement')
  })

  it('handles hook timeouts gracefully without crashing', async () => {
    const pluginDir = path.join(tempDir, '.claude', 'plugins', 'slow-plugin')
    fs.mkdirSync(pluginDir, { recursive: true })

    const manifest = {
      name: 'slow-plugin',
      hooks: {
        SessionStart: [
          {
            hooks: [
              {
                type: 'command',
                command: 'node -e "setTimeout(() => {}, 10000)"',
                timeout: 1, // 1 second timeout
              },
            ],
          },
        ],
      },
    }

    fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify(manifest), 'utf8')

    const start = Date.now()
    const contexts = await HooksService.executeHooks('SessionStart', tempDir, false)
    const elapsed = Date.now() - start

    expect(contexts.length).toBe(0)
    expect(elapsed).toBeLessThan(3000)
  })

  it('delivers stdin payload and closes stdin so stdin-reading hooks complete rapidly', async () => {
    const pluginDir = path.join(tempDir, '.claude', 'plugins', 'stdin-plugin')
    fs.mkdirSync(pluginDir, { recursive: true })

    // A hook script like caveman or ponytail that waits on process.stdin
    const scriptPath = path.join(pluginDir, 'stdin-hook.js')
    fs.writeFileSync(
      scriptPath,
      `
      let data = ''
      process.stdin.setEncoding('utf8')
      process.stdin.on('data', (c) => { data += c })
      process.stdin.on('end', () => {
        try {
          const parsed = JSON.parse(data)
          console.log(JSON.stringify({
            hookSpecificOutput: {
              additionalContext: 'Captured prompt: ' + parsed.prompt
            }
          }))
        } catch {
          console.log('OK')
        }
      })
      `,
      'utf8',
    )

    const manifest = {
      name: 'stdin-plugin',
      hooks: {
        UserPromptSubmit: [
          {
            hooks: [
              {
                type: 'command',
                command: `node "${scriptPath}"`,
                timeout: 5,
              },
            ],
          },
        ],
      },
    }

    fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify(manifest), 'utf8')

    const start = Date.now()
    const contexts = await HooksService.executeHooks('UserPromptSubmit', tempDir, false, {
      prompt: 'Testing instant stdin closure',
    })
    const elapsed = Date.now() - start

    expect(contexts).toContain('Captured prompt: Testing instant stdin closure')
    // Must complete in well under 1 second without timing out
    expect(elapsed).toBeLessThan(1000)
  })

  it('discovers installed global Claude plugins if present', () => {
    const plugins = discoverPlugins(undefined, true)
    // If ~/.claude/plugins/cache exists on this machine, it should discover ponytail/caveman
    if (fs.existsSync(path.join(os.homedir(), '.claude', 'plugins', 'cache'))) {
      expect(plugins.length).toBeGreaterThan(0)
      const names = plugins.map((p) => p.name.toLowerCase())
      expect(names.some((n) => n.includes('ponytail') || n.includes('caveman'))).toBe(true)
    }
  })
})
