import fs from 'node:fs'
import path from 'node:path'
import {
  callGeminiDecision,
  type DecisionQuestion,
  type DecisionRequest,
  type DecisionResult,
} from '../local-llm/decision-client'

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'out',
  'dist',
  'build',
  'release',
  '.next',
  '.nuxt',
  '.vite',
  '.turbo',
  '.cache',
  '.parcel-cache',
  '.wrangler',
  '.tmp-docs',
  '.agent-data',
  '.abpp',
  '.archify',
  '.gitnexus',
  '.claude',
  '.agents',
  '.cursor',
  '.vscode',
  '.idea',
  '_archive',
  'graphify-out',
  '__pycache__',
  '.venv',
  'venv',
])

const EXCLUDED_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.ico', '.webp', '.avif', '.tiff', '.svg',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.zip', '.tar', '.gz', '.7z', '.rar', '.bin', '.exe', '.dll', '.so', '.dylib', '.wasm', '.lock',
  '.mp3', '.mp4', '.wav', '.ogg', '.webm', '.avi', '.mov',
  '.woff', '.woff2', '.ttf', '.eot', '.otf',
])

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'have', 'has', 'are', 'was', 'were',
  'can', 'will', 'not', 'but', 'all', 'any', 'how', 'what', 'when', 'where', 'why', 'please', 'make',
  'dan', 'yang', 'untuk', 'dari', 'dengan', 'pada', 'ada', 'ini', 'itu', 'tidak', 'bisa', 'akan',
  'saya', 'kamu', 'tolong', 'buat', 'ubah', 'cek', 'apakah', 'bagaimana', 'di', 'ke', 'ya', 'yg',
])

const MAX_WALK_FILES = 600
const MAX_FILE_BYTES = 200_000
const MAX_INDEX_CHARS = 40_000
const MAX_SKELETON_CHARS = 550
const DEFAULT_TOP_K = 15

export interface CandidateFileSkeleton {
  path: string
  bm25Score: number
  skeleton: string
}

export interface DecisionFileSelectionResult {
  ok: boolean
  files: string[]
  scored?: Array<{ path: string; score: number; confidence: number }>
  error?: string
  durationMs: number
}

export function tokenizeForSearch(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^a-zA-Z0-9_-]/g, ' ')
    .toLowerCase()
    .split(/[\s_-]+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w))
}

export function collectWorkspaceCandidateFiles(workspaceRoot: string): string[] {
  const results: string[] = []
  const walk = (dir: string) => {
    if (results.length >= MAX_WALK_FILES) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (results.length >= MAX_WALK_FILES) return
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue
        walk(path.join(dir, entry.name))
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase()
        if (EXCLUDED_EXTS.has(ext) || entry.name === 'package-lock.json' || entry.name === 'bun.lock') continue
        const full = path.join(dir, entry.name)
        try {
          const stat = fs.statSync(full)
          if (stat.size === 0 || stat.size > MAX_FILE_BYTES) continue
        } catch {
          continue
        }
        const rel = path.relative(workspaceRoot, full).replace(/\\/g, '/')
        if (rel) results.push(rel)
      }
    }
  }
  walk(workspaceRoot)
  return results
}

export function buildCompactSkeleton(relPath: string, content: string, queryTokens: string[]): string {
  const ext = path.extname(relPath).toLowerCase()
  const lines: string[] = [`File: ${relPath}`]

  if (['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].includes(ext)) {
    const imports = [...content.matchAll(/^\s*import\s+[\s\S]*?\s+from\s+['"]([^'"]+)['"]/gm)]
      .map((m) => m[1])
      .slice(0, 8)
    if (imports.length > 0) lines.push(`Imports: ${imports.join(', ')}`)

    const decls = [
      ...content.matchAll(
        /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|class|const|interface|type)\s+([A-Za-z_$][\w$]*)/gm,
      ),
    ]
      .map((m) => m[0].trim())
      .slice(0, 10)
    if (decls.length > 0) lines.push(`Symbols: ${decls.join(' | ')}`)
  } else if (ext === '.py') {
    const decls = [...content.matchAll(/^(?:async\s+)?(?:def|class)\s+[\w]+[^\n]*/gm)]
      .map((m) => m[0].trim())
      .slice(0, 10)
    if (decls.length > 0) lines.push(`Symbols: ${decls.join(' | ')}`)
  } else {
    const preview = content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .slice(0, 6)
    if (preview.length > 0) lines.push(`Preview: ${preview.join(' | ')}`)
  }

  if (queryTokens.length > 0) {
    const tokenSet = new Set(queryTokens)
    const matchedLines: string[] = []
    for (const rawLine of content.split(/\r?\n/)) {
      const trimmed = rawLine.trim()
      if (!trimmed || trimmed.length > 160) continue
      const lower = trimmed.toLowerCase()
      let hits = 0
      for (const tok of tokenSet) {
        if (lower.includes(tok)) hits++
      }
      if (hits > 0) {
        matchedLines.push(trimmed)
        if (matchedLines.length >= 2) break
      }
    }
    if (matchedLines.length > 0) {
      lines.push(`Matches: ${matchedLines.join(' ; ')}`)
    }
  }

  const joined = lines.join('\n')
  return joined.length > MAX_SKELETON_CHARS ? `${joined.slice(0, MAX_SKELETON_CHARS)}...` : joined
}

export function rankCandidatesWithBm25(
  workspaceRoot: string,
  userTask: string,
  topK: number = DEFAULT_TOP_K,
): CandidateFileSkeleton[] {
  const queryTokens = [...new Set(tokenizeForSearch(userTask))]
  if (queryTokens.length === 0) return []

  const relFiles = collectWorkspaceCandidateFiles(workspaceRoot)
  if (relFiles.length === 0) return []

  const docs: Array<{
    path: string
    content: string
    counts: Map<string, number>
    length: number
  }> = []
  const df = new Map<string, number>()
  let totalLen = 0

  for (const rel of relFiles) {
    let content = ''
    try {
      content = fs.readFileSync(path.join(workspaceRoot, rel), 'utf8')
    } catch {
      continue
    }
    // Weight path tokens 3x so explicit filenames/folders in the prompt rank high
    const pathTokens = tokenizeForSearch(rel)
    const bodyTokens = tokenizeForSearch(content.slice(0, MAX_INDEX_CHARS))
    const allTokens = [...pathTokens, ...pathTokens, ...pathTokens, ...bodyTokens]
    const counts = new Map<string, number>()
    for (const t of allTokens) {
      counts.set(t, (counts.get(t) ?? 0) + 1)
    }
    for (const t of counts.keys()) {
      df.set(t, (df.get(t) ?? 0) + 1)
    }
    totalLen += allTokens.length
    docs.push({ path: rel, content, counts, length: allTokens.length })
  }

  const N = docs.length
  if (N === 0) return []
  const avgLen = totalLen / N || 1
  const k1 = 1.2
  const b = 0.75

  const scored: Array<{ doc: (typeof docs)[number]; score: number }> = []
  for (const doc of docs) {
    let score = 0
    for (const q of queryTokens) {
      const freq = df.get(q) ?? 0
      if (freq === 0) continue
      const tf = doc.counts.get(q) ?? 0
      if (tf === 0) continue
      const idf = Math.log((N - freq + 0.5) / (freq + 0.5) + 1)
      score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * doc.length) / avgLen)))
    }
    if (score > 0) scored.push({ doc, score })
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
    .map(({ doc, score }) => ({
      path: doc.path,
      bm25Score: score,
      skeleton: buildCompactSkeleton(doc.path, doc.content, queryTokens),
    }))
}

const FILE_RELEVANCE_RUBRIC = [
  '0 - Irrelevant: unrelated to the user task.',
  '1 - Tangential: mentions similar terms but not needed to answer or edit.',
  '2 - Helpful context: defines types, config, or docs that inform the task.',
  '3 - Directly needed: must be read or edited to complete or audit the task.',
]

export async function selectRelevantFilesWithDecision(input: {
  userTask: string
  workspaceRoot: string
  maxFiles?: number
  topK?: number
  minScore?: number
  minConfidence?: number
  geminiApiKey?: string
  signal?: AbortSignal
  decisionFn?: (req: DecisionRequest) => Promise<DecisionResult>
}): Promise<DecisionFileSelectionResult> {
  const startedAt = Date.now()
  const maxFiles = input.maxFiles ?? 5
  const topK = input.topK ?? DEFAULT_TOP_K
  const minScore = input.minScore ?? 1.8
  const minConfidence = input.minConfidence ?? 0.4

  const candidates = rankCandidatesWithBm25(input.workspaceRoot, input.userTask, topK)
  if (candidates.length === 0) {
    return { ok: false, files: [], error: 'No BM25 candidate files found', durationMs: Date.now() - startedAt }
  }

  const sharedInput = [
    `User Task:\n${input.userTask.slice(0, 1_500)}`,
    '',
    'Candidate Workspace Files (skeletons):',
    ...candidates.map((c, idx) => `[F${idx + 1}]\n${c.skeleton}`),
  ].join('\n\n')

  const questions: Record<string, DecisionQuestion> = {}
  const keyToPath = new Map<string, string>()
  for (let i = 0; i < candidates.length; i++) {
    const key = `f_${i + 1}`
    const filePath = candidates[i].path
    keyToPath.set(key, filePath)
    questions[key] = {
      type: 'score',
      instructions: `How relevant is candidate [F${i + 1}] (${filePath}) to completing or auditing the User Task?`,
      criteria: FILE_RELEVANCE_RUBRIC,
    }
  }

  const doDecision = input.decisionFn ?? callGeminiDecision
  const res = await doDecision({
    input: sharedInput,
    questions,
    geminiApiKey: input.geminiApiKey,
    signal: input.signal,
  })

  if (!res.ok || !res.answers) {
    return {
      ok: false,
      files: [],
      error: res.error || 'Decision model returned no answers',
      durationMs: Date.now() - startedAt,
    }
  }

  const scored: Array<{ path: string; score: number; confidence: number }> = []
  for (const [key, ans] of Object.entries(res.answers)) {
    const filePath = keyToPath.get(key)
    if (!filePath || typeof ans.score !== 'number') continue
    scored.push({
      path: filePath,
      score: ans.score,
      confidence: typeof ans.confidence === 'number' ? ans.confidence : 0,
    })
  }

  const selected = scored
    .filter((item) => item.score >= minScore && item.confidence >= minConfidence)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxFiles)
    .map((item) => item.path)

  return {
    ok: true,
    files: selected,
    scored: scored.sort((a, b) => b.score - a.score),
    durationMs: Date.now() - startedAt,
  }
}
