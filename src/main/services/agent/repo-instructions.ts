import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'

export interface RepoGrounding {
  instructions: string
  environment: string
}

const MAX_INSTRUCTION_CHARS = 8_000
const TREE_IGNORED_DIRS = new Set([
  '.git',
  '.gitnexus',
  '.archify',
  '.claude',
  '.agents',
  '.cursor',
  '.vscode',
  '.idea',
  '.cache',
  '.parcel-cache',
  '.wrangler',
  '.tmp-docs',
  'node_modules',
  'dist',
  'out',
  'build',
  '.next',
  '.nuxt',
  '__pycache__',
  '.venv',
  'venv',
  'coverage',
  '.agent-data',
  'graphify-out',
  '.pytest_cache',
  '.mypy_cache',
  '.turbo',
  'target',
])

const TREE_MEDIA_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.svg',
  '.ico',
  '.bmp',
  '.pdf',
  '.mp3',
  '.mp4',
  '.wav',
  '.ogg',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.otf',
])

export function buildWorkspaceTree(
  workspacePath: string,
  options: { maxDepth?: number; maxEntries?: number } = {},
): string {
  const maxDepth = options.maxDepth ?? 3
  const maxEntries = options.maxEntries ?? 80
  const lines: string[] = []
  let omitted = 0

  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    const filtered = entries
      .filter((entry) => !TREE_IGNORED_DIRS.has(entry.name))
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
        const aDot = a.name.startsWith('.')
        const bDot = b.name.startsWith('.')
        if (aDot !== bDot) return aDot ? 1 : -1
        return a.name.localeCompare(b.name)
      })

    const dirs = filtered.filter((entry) => entry.isDirectory())
    const files = filtered.filter((entry) => !entry.isDirectory())
    const mediaFiles =
      depth >= 1
        ? files.filter((entry) => TREE_MEDIA_EXTS.has(path.extname(entry.name).toLowerCase()))
        : []
    const collapseMedia = mediaFiles.length >= 4
    const visibleFiles = collapseMedia
      ? files.filter((entry) => !TREE_MEDIA_EXTS.has(path.extname(entry.name).toLowerCase()))
      : files

    const indent = '  '.repeat(depth)
    const emitFiles = () => {
      for (const entry of visibleFiles) {
        if (lines.length >= maxEntries) {
          omitted++
          continue
        }
        lines.push(`${indent}${entry.name}`)
      }
    }

    // At root level (depth 0), list root files first so top-level docs/configs
    // (e.g. README.md, CHATBOT_SETUP.md, package.json) are never crowded out by large subtrees.
    if (depth === 0) {
      emitFiles()
    }

    for (const entry of dirs) {
      if (lines.length >= maxEntries) {
        omitted++
        continue
      }
      lines.push(`${indent}${entry.name}/`)
      if (depth + 1 < maxDepth) {
        walk(path.join(dir, entry.name), depth + 1)
      }
    }

    if (depth > 0) {
      emitFiles()
    }

    if (collapseMedia) {
      if (lines.length >= maxEntries) {
        omitted++
      } else {
        lines.push(`${indent}(${mediaFiles.length} media/asset files)`)
      }
    }
  }

  walk(workspacePath, 0)
  if (!lines.length) return '(empty directory)'
  if (omitted > 0) lines.push(`... (+${omitted} more entries)`)
  return lines.join('\n')
}

const cache = new Map<string, { mtimeMs: number; text: string }>()

function readCapped(abs: string): string {
  try {
    const stat = fs.statSync(abs)
    if (!stat.isFile()) return ''
    const text = fs.readFileSync(abs, 'utf8')
    return text.slice(0, MAX_INSTRUCTION_CHARS)
  } catch {
    return ''
  }
}

function readCached(abs: string): string {
  try {
    const mtimeMs = fs.statSync(abs).mtimeMs
    const hit = cache.get(abs)
    if (hit && hit.mtimeMs === mtimeMs) return hit.text
    const text = readCapped(abs)
    cache.set(abs, { mtimeMs, text })
    return text
  } catch {
    return ''
  }
}

/** Concatenate the repository's agent instructions, capped per file. */
export function loadRepoInstructions(workspacePath: string): string {
  const files = ['AGENTS.md', 'CLAUDE.md', '.agent/rules.md', '.agents/rules.md', 'README.md']
  const sections: string[] = []
  for (const rel of files) {
    const text = readCached(path.join(workspacePath, rel))
    if (text.trim()) sections.push(`### ${rel}\n${text.trim()}`)
  }
  return sections.join('\n\n')
}

function execText(command: string, args: string[], cwd: string): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      { cwd, timeout: 3_000, maxBuffer: 512 * 1024 },
      (error, stdout) => {
        if (error) {
          resolve('')
          return
        }
        resolve(String(stdout || '').trim())
      },
    )
  })
}

function readPackageScripts(workspacePath: string): string {
  try {
    const raw = fs.readFileSync(path.join(workspacePath, 'package.json'), 'utf8')
    const parsed = JSON.parse(raw)
    return Object.keys(parsed.scripts ?? {}).join(', ')
  } catch {
    return ''
  }
}

/** A short, never-throwing snapshot of branch, dirty state, scripts and platform. */
export async function buildEnvironmentSnapshot(workspacePath: string): Promise<string> {
  const [branch, status] = await Promise.all([
    execText('git', ['branch', '--show-current'], workspacePath),
    execText('git', ['status', '--porcelain'], workspacePath),
  ])

  const scripts = readPackageScripts(workspacePath)
  const shell = process.env.SHELL || process.env.ComSpec || ''
  const tree = buildWorkspaceTree(workspacePath)
  const lines = [
    `- Workspace: ${workspacePath}`,
    branch ? `- Branch: ${branch}` : '',
    status
      ? `- Working tree changes:\n${status.split('\n').slice(0, 20).join('\n')}`
      : '- Working tree: clean (or not a git repository)',
    scripts ? `- package.json scripts: ${scripts}` : '',
    `- Node: ${process.version}`,
    `- Platform: ${process.platform} ${process.arch} (${os.release()})`,
    shell ? `- Shell: ${shell}` : '',
  ].filter(Boolean)

  return `## Environment Snapshot\n${lines.join('\n')}\n\n### Project Tree\n\`\`\`\n${tree}\n\`\`\``
}

export async function buildRepoGrounding(workspacePath: string): Promise<RepoGrounding> {
  const [instructions, environment] = await Promise.all([
    Promise.resolve(loadRepoInstructions(workspacePath)),
    buildEnvironmentSnapshot(workspacePath),
  ])
  return { instructions, environment }
}

/** @internal test helper */
export function _clearRepoInstructionsCache(): void {
  cache.clear()
}
