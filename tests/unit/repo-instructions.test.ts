import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildEnvironmentSnapshot,
  buildWorkspaceTree,
  loadRepoInstructions,
  _clearRepoInstructionsCache,
} from '../../src/main/services/agent/repo-instructions'

describe('repo-instructions', () => {
  let dir: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-repo-'))
    _clearRepoInstructionsCache()
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('loads AGENTS.md and package scripts', async () => {
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '## Commands\nnpm test\n')
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ scripts: { test: 'vitest', build: 'tsc' } }),
    )

    const instructions = loadRepoInstructions(dir)
    expect(instructions).toContain('AGENTS.md')
    expect(instructions).toContain('npm test')

    const snapshot = await buildEnvironmentSnapshot(dir)
    expect(snapshot).toContain(dir)
    expect(snapshot).toContain('test')
    expect(snapshot).toContain('build')
  })

  it('caps very large instruction files', () => {
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'x'.repeat(20_000))
    const instructions = loadRepoInstructions(dir)
    expect(instructions.length).toBeLessThanOrEqual(8_100)
  })

  it('tolerates a missing README', () => {
    expect(loadRepoInstructions(dir)).toBe('')
  })

  it('builds a bounded project folder tree ignoring noisy directories', async () => {
    expect(buildWorkspaceTree(dir)).toBe('(empty directory)')

    fs.mkdirSync(path.join(dir, 'src', 'utils'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true })
    fs.mkdirSync(path.join(dir, '__pycache__'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'src', 'index.ts'), 'export {}')
    fs.writeFileSync(path.join(dir, 'src', 'utils', 'helper.ts'), 'export {}')
    fs.writeFileSync(path.join(dir, 'node_modules', 'pkg', 'index.js'), '')
    fs.writeFileSync(path.join(dir, 'README.md'), '# hi')

    const tree = buildWorkspaceTree(dir)
    expect(tree).toContain('src/')
    expect(tree).toContain('  utils/')
    expect(tree).toContain('    helper.ts')
    expect(tree).toContain('README.md')
    expect(tree).not.toContain('node_modules')
    expect(tree).not.toContain('__pycache__')

    const snapshot = await buildEnvironmentSnapshot(dir)
    expect(snapshot).toContain('### Project Tree')
    expect(snapshot).toContain('src/')
  })

  it('collapses static media/asset files in subdirectories so source files stay visible', () => {
    fs.mkdirSync(path.join(dir, 'assets', 'img'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'components'), { recursive: true })
    for (let i = 1; i <= 10; i++) {
      fs.writeFileSync(path.join(dir, 'assets', 'img', `photo_${i}.webp`), '')
    }
    fs.writeFileSync(path.join(dir, 'components', 'ChatbotSection.tsx'), 'export {}')

    const tree = buildWorkspaceTree(dir, { maxEntries: 12 })
    expect(tree).toContain('assets/')
    expect(tree).toContain('  img/')
    expect(tree).toContain('    (10 media/asset files)')
    expect(tree).not.toContain('photo_1.webp')
    expect(tree).toContain('components/')
    expect(tree).toContain('  ChatbotSection.tsx')
  })

  it('ignores dot-tool cache dirs (.gitnexus, .archify, .claude), lists root docs first, and sorts non-dot dirs before .github', () => {
    fs.mkdirSync(path.join(dir, '.gitnexus', 'parse-cache'), { recursive: true })
    fs.mkdirSync(path.join(dir, '.archify', 'workflow-1'), { recursive: true })
    fs.mkdirSync(path.join(dir, '.claude', 'skills'), { recursive: true })
    fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'services', 'chatbot-worker'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true })

    for (let i = 1; i <= 40; i++) {
      fs.writeFileSync(path.join(dir, '.gitnexus', 'parse-cache', `hash_${i}.v8`), '')
    }
    fs.writeFileSync(path.join(dir, '.archify', 'workflow-1', 'out.html'), '')
    fs.writeFileSync(path.join(dir, '.claude', 'settings.local.json'), '{}')
    fs.writeFileSync(path.join(dir, '.github', 'workflows', 'main.yml'), '')
    fs.writeFileSync(path.join(dir, 'services', 'chatbot-worker', 'index.ts'), '')
    fs.writeFileSync(path.join(dir, 'src', 'App.tsx'), '')
    fs.writeFileSync(path.join(dir, 'CHATBOT_SETUP.md'), '# setup')
    fs.writeFileSync(path.join(dir, 'CHATBOT_WORKFLOW.md'), '# workflow')

    const tree = buildWorkspaceTree(dir, { maxEntries: 15 })
    expect(tree).not.toContain('.gitnexus')
    expect(tree).not.toContain('.archify')
    expect(tree).not.toContain('.claude')
    expect(tree).toContain('CHATBOT_SETUP.md')
    expect(tree).toContain('CHATBOT_WORKFLOW.md')
    expect(tree).toContain('services/')
    expect(tree).toContain('src/')
    // Root docs appear first, and non-dot dirs appear before .github/
    expect(tree.indexOf('CHATBOT_SETUP.md')).toBeLessThan(tree.indexOf('services/'))
    expect(tree.indexOf('services/')).toBeLessThan(tree.indexOf('.github/'))
  })
})
