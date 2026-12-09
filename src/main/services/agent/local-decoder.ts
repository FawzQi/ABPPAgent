import fs from 'fs'
import path from 'path'
import type { CustomToolsConfig, ToolCall, ToolResult } from '@shared/types'
import { DEFAULT_CUSTOM_TOOLS_CONFIG } from '@shared/types'
import type { ParsedAssistantResponse } from './parser'
import type { OllamaConfig } from '../local-llm/ollama-client'
import {
  coordinatorChatStructured,
  type CoordinatorBackend,
  type CoordinatorStructuredRequest,
  type CoordinatorStructuredResult,
} from '../local-llm/coordinator-client'
import { callGeminiDecision, type DecisionQuestion } from '../local-llm/decision-client'
import { isVerificationCommand } from './verification'
import { MAX_NON_FILE_RESULT_CHARS, MAX_TURN_RESULTS_CHARS } from './budget'

export interface PatchHunk {
  TargetContent: string
  ReplacementContent: string
}

export interface ExtractedBlock {
  id: string
  type: 'code' | 'patch' | 'bash'
  lang: string
  content: string
  hunks?: PatchHunk[]
  filePath?: string
  lineCount: number
}

export interface BlockExtractionResult {
  skeleton: string
  blocks: Map<string, ExtractedBlock>
  blockOrder: string[]
}

export interface DecodedAction {
  tool:
    | 'write_file'
    | 'replace_file_content'
    | 'apply_patch'
    | 'run_command'
    | 'read_file'
    | 'delete_file'
    | 'grep_search'
    | 'glob'
    | 'list_directory'
    | 'ask_user'
    | 'finish'
  path?: string
  block_id?: string
  command?: string
  query?: string
  pattern?: string
  start_line?: number
  end_line?: number
  question?: string
  options?: string[]
  summary?: string
}

export interface LocalFollowUpDecision {
  decision: 'finish' | 'follow_up'
  summary?: string
  followUpPrompt?: string
}

export type LocalFollowUpDeciderFn = (input: {
  userTask: string
  webChatResponse: string
  executedCalls: ToolCall[]
  toolResults: ToolResult[]
  ollamaConfig?: OllamaConfig
  signal?: AbortSignal
}) => Promise<{ ok: boolean; data?: LocalFollowUpDecision; error?: string; durationMs?: number }>

export interface LocalDecodedEnvelope {
  intent: 'tool_calls' | 'ask_user' | 'finish'
  summary?: string
  question?: string
  options?: string[]
  actions?: DecodedAction[]
}

export type LocalDecoderFn = (
  rawResponse: string,
  options?: {
    userTask?: string
    customTools?: CustomToolsConfig
    ollamaConfig?: OllamaConfig
    workspaceRoot?: string
    signal?: AbortSignal
  },
) => Promise<{ ok: boolean; parsed?: ParsedAssistantResponse; error?: string; durationMs?: number }>

const SHELL_LANGS = new Set(['bash', 'sh', 'shell', 'zsh', 'console', 'powershell', 'ps1', 'cmd', 'bat'])
const KNOWN_CODE_LANGS = new Set([
  ...SHELL_LANGS,
  'python', 'py', 'typescript', 'ts', 'tsx', 'javascript', 'js', 'jsx',
  'json', 'yaml', 'yml', 'toml', 'html', 'css', 'scss', 'sql', 'go', 'rust', 'rs',
  'java', 'c', 'cpp', 'csharp', 'cs', 'ruby', 'rb', 'php', 'swift', 'kotlin', 'diff', 'patch', 'markdown', 'md', 'text', 'txt',
])
const SHELL_FILE_EXTS = new Set(['.sh', '.bash', '.zsh', '.fish', '.ps1', '.bat', '.cmd', ''])
const SEARCH_REPLACE_RE = /<<<<<<< SEARCH[ \t]*\r?\n([\s\S]*?)\r?\n=======[ \t]*\r?\n([\s\S]*?)>>>>>>> REPLACE/g
const FENCE_OPEN_RE = /^(`{3,}|~{3,})([a-zA-Z0-9_+-]*)(?:[ \t:]([^\r\n]*))?[ \t]*$/
const THOUGHT_BLOCK_RE = /<(?:thought|think)>[\s\S]*?<\/(?:thought|think)>/gi
const EXPLICIT_DONE_RE = /(?:^|\n)\s*(?:\*\*)?STATUS\s*:\s*DONE(?:\*\*)?\b/i
const COMPLETION_PHRASE_RE =
  /\b(?:task\s+(?:is\s+)?(?:functionally\s+)?complete|done\s*[—–-]\s*no further changes|stopping\s+(?:execution|the command loop|here)|no further changes needed|final state\s*[—–:-]|semua verifikasi lolos|skrip siap dipakai|siap digunakan|siap download|tinggal ganti url|mau saya tambahkan fitur lain|coba jalankan lagi dengan\b)/i
const PLACEHOLDER_PATH_RE =
  /\[BLOCK_|^BLOCK_\d+$|\[FILE_PATH\]|\[outdir\]|<[^>]+>|\/path\/to\/|\.\.\.|[\r\n]|[?*|]|\s+\([^)]*\)\s*$/i
const PARTIAL_EDIT_PROSE_RE =
  /(?:ganti bagian|ubah bagian|perbarui bagian|tambahkan di dalam|cari bagian|di dalam\s+`?<|replace\s+(?:the\s+)?[^\n]{0,40}\s+section|update\s+(?:the\s+)?[^\n]{0,40}\s+section|add\s+inside|insert\s+into)/i
const PLACEHOLDER_CMD_RE =
  /\[BLOCK_|\[FILE_PATH\]|\[CONTENT_FROM_BLOCK_|Executing BLOCK_|<REAL_ID>|<playlist-url>|<url>|<YOUR_[A-Z0-9_]+>|YOUR_LIST_ID|\/path\/to\/|\.\.\.content\.\.\.|^\.{3}$|^\s*printf\s+'%s\\n'\s+"\.\.\."\s*$|PLx{3,}|xxxx|URL_ASLI|URL_DI_BAWAH_INI|\bhttps?:\/\/[^\s"']*\.\.\.|(?:\s|^)URL(?:\s|$)/i

export function stripThinkingNoise(rawText: string): string {
  return rawText.replace(THOUGHT_BLOCK_RE, '').trim()
}

export function isPlaceholderOrUsageCommand(cmd: string): boolean {
  const trimmed = cmd.trim()
  if (!trimmed) return true
  if (PLACEHOLDER_CMD_RE.test(trimmed)) return true
  // Reject commands that look like raw Python/TS source code accidentally routed to bash
  if (/^#!\/usr\/bin\/env\s+python|^\s*(?:import\s+\w+|from\s+\w+\s+import|def\s+\w+\s*\(|export\s+(?:const|function|interface|class)\s+)/m.test(trimmed)) {
    return true
  }
  return false
}

export function sanitizeDecodedPath(raw?: string): string {
  if (!raw) return ''
  let cleaned = raw
    .trim()
    .replace(/^(?:\*\*|__)+|(?:\*\*|__)+$/g, '')
    .replace(/^`+|`+$/g, '')
    .replace(/^["']|["']$/g, '')
    .replace(/^(?:File|Path)\s*:\s*/i, '')
    .replace(/^(?:\*\*|__)+|(?:\*\*|__)+$/g, '')
    .replace(/^`+|`+$/g, '')
    .replace(/^["']|["']$/g, '')
    .trim()
  if (!cleaned || PLACEHOLDER_PATH_RE.test(cleaned)) return ''
  return cleaned
}

export function extractExplicitFileDirective(line: string): string {
  const stripped = line
    .trim()
    .replace(/^(?:>+\s*|#{1,6}\s+|[-*]\s+)+/, '')
    .replace(/^(?:\*\*|__|`)+/, '')
    .trim()
  const match = stripped.match(/^(?:File|Path)\s*:\s*(.+)$/i)
  if (!match) return ''
  const rest = match[1]
    .trim()
    .replace(/^(?:\*\*|__)+/, '')
    .replace(/(?:\*\*|__)+$/, '')
    .trim()
  return sanitizeDecodedPath(rest)
}

export function hasExplicitFileDirective(text: string): boolean {
  return text.split(/\r?\n/).some((line) => extractExplicitFileDirective(line).length > 0)
}

export function extractExplicitReadDirective(line: string): string {
  const stripped = line
    .trim()
    .replace(/^(?:>+\s*|#{1,6}\s+|[-*]\s+)+/, '')
    .replace(/^(?:\*\*|__|`)+/, '')
    .trim()
  const match = stripped.match(/^Read\s*:\s*(.+)$/i)
  if (!match) return ''
  const rest = match[1]
    .trim()
    .replace(/^(?:\*\*|__)+/, '')
    .replace(/(?:\*\*|__)+$/, '')
    .trim()
  return isValidDecodedFilePath(rest)
}

export function extractExplicitDeleteDirective(line: string): string {
  const stripped = line
    .trim()
    .replace(/^(?:>+\s*|#{1,6}\s+|[-*]\s+)+/, '')
    .replace(/^(?:\*\*|__|`)+/, '')
    .trim()
  const match = stripped.match(/^Delete\s*:\s*(.+)$/i)
  if (!match) return ''
  const rest = match[1]
    .trim()
    .replace(/^(?:\*\*|__)+/, '')
    .replace(/(?:\*\*|__)+$/, '')
    .trim()
  return isValidDecodedFilePath(rest)
}

export function hasExplicitReadOrDeleteDirective(text: string): boolean {
  return text
    .split(/\r?\n/)
    .some((line) => extractExplicitReadDirective(line).length > 0 || extractExplicitDeleteDirective(line).length > 0)
}

export function sliceActionsSection(skeleton: string): {
  scopedSkeleton: string
  hasActionsSection: boolean
  allowedBlockIds: Set<string>
} {
  const lines = skeleton.split(/\r?\n/)
  let startIdx = -1
  let startLevel = 0

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].trim().match(/^(#{1,3})\s+(?:(?:\d+[.)]\s*)?)(?:Actions?|Eksekusi|Aksi)\b/i)
    if (m) {
      startIdx = i + 1
      startLevel = m[1].length
      break
    }
  }

  if (startIdx === -1) {
    return { scopedSkeleton: skeleton, hasActionsSection: false, allowedBlockIds: new Set() }
  }

  let endIdx = lines.length
  for (let i = startIdx; i < lines.length; i++) {
    const hm = lines[i].trim().match(/^(#{1,6})\s+/)
    if (hm && hm[1].length <= startLevel) {
      endIdx = i
      break
    }
  }

  const scopedSkeleton = lines.slice(startIdx, endIdx).join('\n').trim()
  const allowedBlockIds = new Set<string>()
  const blockRe = /\[(BLOCK_\d+)\s+\(/g
  let bm: RegExpExecArray | null
  while ((bm = blockRe.exec(scopedSkeleton)) !== null) {
    allowedBlockIds.add(bm[1])
  }
  return { scopedSkeleton, hasActionsSection: true, allowedBlockIds }
}

function extractFilePathFromFenceMeta(meta?: string): string {
  const trimmed = (meta || '').trim()
  if (!trimmed) return ''
  const attrMatch = trimmed.match(/(?:^|\s)(?:file|path|title)\s*=\s*["'`]?([^\s"'`]+)["'`]?/i)
  const candidate = attrMatch ? attrMatch[1] : trimmed.split(/\s+/)[0]
  if (!candidate || (!candidate.includes('.') && !candidate.includes('/'))) return ''
  if (/\s/.test(candidate)) return ''
  return sanitizeDecodedPath(candidate)
}

export function isExplicitFinishReply(rawText: string, extraction: BlockExtractionResult): boolean {
  const cleaned = stripThinkingNoise(rawText)
  if (!cleaned) return false
  if (EXPLICIT_DONE_RE.test(cleaned)) return true

  if (COMPLETION_PHRASE_RE.test(cleaned)) {
    // If there are patch blocks or explicit "File: <path>" edit directives, it's still editing.
    const hasPatch = [...extraction.blocks.values()].some((b) => b.type === 'patch')
    const hasFileDirective =
      hasExplicitFileDirective(cleaned) || [...extraction.blocks.values()].some((b) => Boolean(b.filePath))
    if (hasPatch || hasFileDirective) return false

    // If every bash block (if any) is a usage/placeholder example, treat as finished.
    const bashBlocks = [...extraction.blocks.values()].filter((b) => b.type === 'bash')
    const allBashAreUsageOrPlaceholder = bashBlocks.every((b) => isPlaceholderOrUsageCommand(b.content))
    if (allBashAreUsageOrPlaceholder) return true
  }

  return false
}

export function parseSearchReplaceHunks(text: string): PatchHunk[] {
  const hunks: PatchHunk[] = []
  const re = new RegExp(SEARCH_REPLACE_RE.source, 'g')
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    hunks.push({
      TargetContent: match[1],
      ReplacementContent: match[2].replace(/\r?\n$/, ''),
    })
  }
  return hunks
}

export function parseUnifiedDiffHunks(text: string): { hunks: PatchHunk[]; filePath?: string } {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const hunks: PatchHunk[] = []
  let filePath: string | undefined
  let inHunk = false
  let targetLines: string[] = []
  let replacementLines: string[] = []

  const flush = () => {
    if (!inHunk) return
    const target = targetLines.join('\n')
    const replacement = replacementLines.join('\n')
    if (target !== replacement && (target.trim().length > 0 || replacement.trim().length > 0)) {
      hunks.push({ TargetContent: target, ReplacementContent: replacement })
    }
    targetLines = []
    replacementLines = []
    inHunk = false
  }

  for (const line of lines) {
    if (line.startsWith('+++ ')) {
      const raw = line.slice(4).trim().split(/\t/)[0]
      if (raw && raw !== '/dev/null') {
        const stripped = raw.replace(/^b\//, '')
        const clean = sanitizeDecodedPath(stripped)
        if (clean) filePath = clean
      }
      continue
    }
    if (line.startsWith('--- ') || line.startsWith('diff --git ') || line.startsWith('index ')) {
      continue
    }
    if (line.startsWith('@@')) {
      flush()
      inHunk = true
      continue
    }
    if (!inHunk) continue
    if (line.startsWith('\\ No newline at end of file')) continue
    if (line.startsWith('+')) {
      replacementLines.push(line.slice(1))
    } else if (line.startsWith('-')) {
      targetLines.push(line.slice(1))
    } else if (line.startsWith(' ')) {
      const content = line.slice(1)
      targetLines.push(content)
      replacementLines.push(content)
    } else if (line === '') {
      targetLines.push('')
      replacementLines.push('')
    }
  }
  flush()
  return { hunks, filePath }
}

const SHEBANG_SCRIPT_RE = /^#!\/(?:usr\/bin\/env\s+|bin\/)/

const SHELL_FIRST_LINE_RE =
  /^(?:#!\/(?:usr\/bin\/env\s+)?(?:ba|z|da)?sh\b|(?:cat\s+<<|cd\s+|mkdir\s+|chmod\s+|cp\s+|mv\s+|rm\s+|echo\s+|printf\s+|python3?\s+|pip3?\s+|node\s+|npm\s+|npx\s+|git\s+|curl\s+|wget\s+|ffmpeg\s+|yt-dlp\s+))/i

function looksLikeShellSnippet(body: string): boolean {
  const firstLine = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !l.startsWith('#'))
  const rawFirst = body.trimStart()
  if (rawFirst.startsWith('#!/bin/bash') || rawFirst.startsWith('#!/bin/sh') || rawFirst.startsWith('#!/usr/bin/env bash')) {
    return true
  }
  return Boolean(firstLine && SHELL_FIRST_LINE_RE.test(firstLine))
}

function inferCodeLangFromBody(body: string): string {
  const trimmed = body.trimStart()
  if (/^<!doctype\s+html|^<html[\s>]/i.test(trimmed)) return 'html'
  if (/^#!\/usr\/bin\/env\s+python|^(?:import\s+\w+|from\s+\w+\s+import\s+)/m.test(trimmed)) return 'python'
  return 'text'
}

export function extractResponseBlocks(rawText: string): BlockExtractionResult {
  const blocks = new Map<string, ExtractedBlock>()
  const blockOrder: string[] = []
  let nextIdx = 1

  const registerBlock = (
    type: ExtractedBlock['type'],
    lang: string,
    content: string,
    hunks?: PatchHunk[],
    filePath?: string,
  ): string => {
    const id = `BLOCK_${nextIdx++}`
    const normalized = type === 'bash'
      ? content.replace(/\r\n/g, '\n').trim()
      : content.replace(/\r\n/g, '\n').replace(/\n+$/, '')
    const lineCount = normalized ? normalized.split('\n').length : 0
    blocks.set(id, { id, type, lang, content: normalized, hunks, filePath: filePath || undefined, lineCount })
    blockOrder.push(id)
    const filePart = filePath ? `, file="${filePath}"` : ''
    if (type === 'patch' && hunks?.length) {
      return `[${id} (patch, ${hunks.length} hunk${hunks.length > 1 ? 's' : ''}${filePart})]`
    }
    if (type === 'bash') {
      const preview = normalized.split('\n')[0].slice(0, 80)
      return `[${id} (bash, ${lineCount} line${lineCount === 1 ? '' : 's'}: ${JSON.stringify(preview)})]`
    }
    const preview = normalized.split('\n')[0].slice(0, 60)
    return `[${id} (${lang || type}, ${lineCount} lines${filePart}: ${JSON.stringify(preview)})]`
  }

  // 1. Strip any leaked <thought>/<think> blocks and replace fenced code blocks (supporting 3+ backticks/tildes
  // so 4-backtick markdown files can safely contain nested 3-backtick code blocks, plus DOM-scraped language lines).
  const cleanedLines = stripThinkingNoise(rawText).replace(/\r\n/g, '\n').split('\n')
  const outLines: string[] = []
  let i = 0
  while (i < cleanedLines.length) {
    const line = cleanedLines[i]
    const openMatch = line.match(FENCE_OPEN_RE)
    if (!openMatch) {
      outLines.push(line)
      i++
      continue
    }

    const fenceToken = openMatch[1]
    const fenceChar = fenceToken[0]
    const fenceLen = fenceToken.length
    const rawLang = (openMatch[2] || '').trim().toLowerCase()
    const fenceMeta = openMatch[3]

    // Find matching closing fence (same char, length >= opening fence length).
    // Track open SEARCH/REPLACE hunks so an inner ``` line inside a patch hunk
    // never prematurely closes a 3-backtick outer fence.
    let closeIdx = -1
    let firstFenceCloseIdx = -1
    let inSearchReplace = false
    for (let j = i + 1; j < cleanedLines.length; j++) {
      const t = cleanedLines[j].trim()
      if (/^<{5,}\s*SEARCH\s*$/.test(t)) {
        inSearchReplace = true
        continue
      }
      if (/^>{5,}\s*REPLACE\s*$/.test(t)) {
        inSearchReplace = false
        continue
      }
      if (t.length >= fenceLen && t[0] === fenceChar && [...t].every((ch) => ch === fenceChar)) {
        if (firstFenceCloseIdx === -1) firstFenceCloseIdx = j
        if (!inSearchReplace) {
          closeIdx = j
          break
        }
      }
    }
    if (closeIdx === -1) closeIdx = firstFenceCloseIdx

    if (closeIdx === -1) {
      outLines.push(line)
      i++
      continue
    }

    let lang = rawLang
    if (!lang) {
      // Check for a standalone language label on the line above (with at most 1 blank line in between)
      let lookback = outLines.length - 1
      if (lookback >= 0 && outLines[lookback].trim() === '') lookback--
      if (lookback >= 0) {
        const candidate = outLines[lookback].trim().toLowerCase()
        if (KNOWN_CODE_LANGS.has(candidate)) {
          lang = candidate
          outLines.length = lookback
        }
      }
    }

    const body = cleanedLines.slice(i + 1, closeIdx).join('\n')
    const fenceFilePath = extractFilePathFromFenceMeta(fenceMeta)
    const searchReplaceHunks = parseSearchReplaceHunks(body)
    const unifiedDiff =
      searchReplaceHunks.length === 0 && (lang === 'diff' || lang === 'patch')
        ? parseUnifiedDiffHunks(body)
        : null
    const hunks = searchReplaceHunks.length > 0 ? searchReplaceHunks : unifiedDiff?.hunks ?? []
    const resolvedFilePath = fenceFilePath || unifiedDiff?.filePath || ''

    if (hunks.length > 0) {
      outLines.push(registerBlock('patch', lang || 'patch', body, hunks, resolvedFilePath))
    } else if (SHEBANG_SCRIPT_RE.test(body.trimStart())) {
      const inferredLang = !lang || lang === 'text' ? inferCodeLangFromBody(body) : lang
      outLines.push(registerBlock('code', inferredLang, body, undefined, resolvedFilePath))
    } else if (SHELL_LANGS.has(lang) || ((!lang || lang === 'text') && looksLikeShellSnippet(body))) {
      outLines.push(registerBlock('bash', lang || 'bash', body))
    } else {
      const inferredLang = !lang || lang === 'text' ? inferCodeLangFromBody(body) : lang
      outLines.push(registerBlock('code', inferredLang, body, undefined, resolvedFilePath))
    }
    i = closeIdx + 1
  }

  let skeleton = outLines.join('\n')

  // 2. Replace any bare SEARCH/REPLACE blocks outside markdown fences
  skeleton = skeleton.replace(SEARCH_REPLACE_RE, (full, target: string, replacement: string) => {
    return registerBlock('patch', 'patch', full, [
      { TargetContent: target, ReplacementContent: replacement.replace(/\r?\n$/, '') },
    ])
  })

  return { skeleton, blocks, blockOrder }
}

export function buildDecoderUserPrompt(skeletonInput: string, userTask?: string): string {
  const sections: string[] = []
  if (userTask && userTask.trim()) {
    sections.push(
      '=== ORIGINAL USER TASK ===',
      userTask.trim().slice(0, 1_500),
      '',
    )
  }
  sections.push(
    '=== WEB CHAT ASSISTANT RESPONSE (IMPLEMENT THIS — NOT A MESSAGE FROM THE USER) ===',
    skeletonInput,
    '',
    '=== DECODER REMINDER ===',
    '- Every [BLOCK_n (...)] placeholder holds the COMPLETE verbatim code or command in memory (it is NOT truncated or missing). Pass block_id="BLOCK_n" to write_file/apply_patch/run_command.',
    '- If code or patch blocks are present above, you MUST emit write_file/apply_patch calls to save them and ignore any optional closing offers (e.g. "Mau saya tambahkan fitur lain?" / "Would you like me to add...").',
  )
  return sections.join('\n')
}

function isShellFilePath(filePath: string): boolean {
  const dot = filePath.lastIndexOf('.')
  const ext = dot >= 0 ? filePath.slice(dot).toLowerCase() : ''
  return SHELL_FILE_EXTS.has(ext)
}

export function hydrateDecodedEnvelope(
  envelope: LocalDecodedEnvelope,
  extraction: BlockExtractionResult,
  rawResponse: string,
): ParsedAssistantResponse {
  const toolCalls: ToolCall[] = []
  const usedRunCommandBlocks = new Set<string>()
  let callSeq = 1
  const makeId = () => `local_${Date.now()}_${callSeq++}`

  const actions = Array.isArray(envelope.actions) ? envelope.actions : []

  for (const action of actions) {
    const normalizedBlockId = action.block_id
      ? action.block_id.trim().toUpperCase().replace(/^BLOCK(\d+)$/, 'BLOCK_$1')
      : ''
    const block = normalizedBlockId ? extraction.blocks.get(normalizedBlockId) : undefined
    const filePath = sanitizeDecodedPath(action.path)

    switch (action.tool) {
      case 'write_file': {
        if (!filePath || !block) break
        // Guard against clobbering a non-shell source file (e.g. .py/.ts) with a bash usage block
        if (block.type === 'bash' && !isShellFilePath(filePath)) break
        // Safety upgrade: if lfm3 labeled a SEARCH/REPLACE patch block as write_file,
        // hydrate it as a patch instead of overwriting the file with conflict markers.
        if (block.type === 'patch' && block.hunks?.length) {
          if (block.hunks.length === 1) {
            toolCalls.push({
              id: makeId(),
              name: 'replace_file_content',
              arguments: {
                TargetFile: filePath,
                TargetContent: block.hunks[0].TargetContent,
                ReplacementContent: block.hunks[0].ReplacementContent,
              },
            })
          } else {
            toolCalls.push({
              id: makeId(),
              name: 'apply_patch',
              arguments: {
                TargetFile: filePath,
                Edits: block.hunks,
              },
            })
          }
          break
        }
        toolCalls.push({
          id: makeId(),
          name: 'write_file',
          arguments: {
            TargetFile: filePath,
            CodeContent: block.content,
            Overwrite: true,
          },
        })
        break
      }

      case 'replace_file_content':
      case 'apply_patch': {
        if (!filePath || !block) break
        if (block.hunks && block.hunks.length === 1) {
          toolCalls.push({
            id: makeId(),
            name: 'replace_file_content',
            arguments: {
              TargetFile: filePath,
              TargetContent: block.hunks[0].TargetContent,
              ReplacementContent: block.hunks[0].ReplacementContent,
            },
          })
        } else if (block.hunks && block.hunks.length > 1) {
          toolCalls.push({
            id: makeId(),
            name: 'apply_patch',
            arguments: {
              TargetFile: filePath,
              Edits: block.hunks,
            },
          })
        } else {
          // If the block wasn't a SEARCH/REPLACE patch, fall back to full write_file
          toolCalls.push({
            id: makeId(),
            name: 'write_file',
            arguments: {
              TargetFile: filePath,
              CodeContent: block.content,
              Overwrite: true,
            },
          })
        }
        break
      }

      case 'run_command': {
        // Never pipe a non-bash code block (e.g. Python/HTML/TS source) into shell,
        // unless it's an unlabeled text block that actually starts with a shell command.
        if (block && block.type !== 'bash' && !(block.lang === 'text' && looksLikeShellSnippet(block.content))) {
          break
        }

        const inlineCmd = (action.command || '').trim()
        // Strict verbatim grounding: an inline command is only accepted if it literally
        // appears in the original Web Chat reply (blocks lfm3 hallucinated commands).
        const isGroundedInline = Boolean(inlineCmd && rawResponse.includes(inlineCmd))

        let cmd = ''
        if (block && !usedRunCommandBlocks.has(block.id)) {
          cmd = isGroundedInline && inlineCmd !== block.content && !block.content.includes(inlineCmd)
            ? inlineCmd
            : block.content.trim()
          if (cmd === block.content.trim()) {
            usedRunCommandBlocks.add(block.id)
          }
        } else if (isGroundedInline) {
          cmd = inlineCmd
        }

        if (!cmd || isPlaceholderOrUsageCommand(cmd)) break
        toolCalls.push({
          id: makeId(),
          name: 'run_command',
          arguments: { CommandLine: cmd },
        })
        break
      }

      case 'read_file': {
        if (!filePath) break
        const args: Record<string, any> = { AbsolutePath: filePath }
        if (typeof action.start_line === 'number' && action.start_line > 0) args.StartLine = action.start_line
        if (typeof action.end_line === 'number' && action.end_line > 0) args.EndLine = action.end_line
        toolCalls.push({
          id: makeId(),
          name: 'read_file',
          arguments: args,
        })
        break
      }

      case 'delete_file': {
        if (!filePath) break
        toolCalls.push({
          id: makeId(),
          name: 'delete_file',
          arguments: { TargetFile: filePath },
        })
        break
      }

      case 'grep_search': {
        const query = (action.query || '').trim()
        if (!query) break
        const args: Record<string, any> = { Query: query }
        if (filePath) args.Path = filePath
        toolCalls.push({
          id: makeId(),
          name: 'grep_search',
          arguments: args,
        })
        break
      }

      case 'glob': {
        const pattern = (action.pattern || '').trim()
        if (!pattern) break
        const args: Record<string, any> = { Pattern: pattern }
        if (filePath) args.DirectoryPath = filePath
        toolCalls.push({
          id: makeId(),
          name: 'glob',
          arguments: args,
        })
        break
      }

      case 'list_directory': {
        toolCalls.push({
          id: makeId(),
          name: 'list_directory',
          arguments: { DirectoryPath: filePath || '.' },
        })
        break
      }

      case 'ask_user': {
        const q = (action.question || envelope.question || '').trim()
        if (!q) break
        const args: Record<string, any> = { Question: q }
        if (Array.isArray(action.options) && action.options.length > 0) {
          args.Options = action.options
        } else if (Array.isArray(envelope.options) && envelope.options.length > 0) {
          args.Options = envelope.options
        }
        toolCalls.push({
          id: makeId(),
          name: 'ask_user',
          arguments: args,
        })
        break
      }

      case 'finish': {
        if (action.summary && !envelope.summary) {
          envelope.summary = action.summary
        }
        envelope.intent = 'finish'
        break
      }
    }
  }

  // If intent is ask_user and no other tool calls were emitted, synthesize ask_user
  if (envelope.intent === 'ask_user' && toolCalls.length === 0) {
    const q = (envelope.question || envelope.summary || rawResponse.trim()).trim()
    if (q) {
      const args: Record<string, any> = { Question: q }
      if (Array.isArray(envelope.options) && envelope.options.length > 0) {
        args.Options = envelope.options
      }
      toolCalls.push({
        id: makeId(),
        name: 'ask_user',
        arguments: args,
      })
    }
  }

  // Explicit finish when no actions are pending
  if (envelope.intent === 'finish' && toolCalls.length === 0) {
    return {
      cleanContent: (envelope.summary || rawResponse).trim(),
      toolCalls: [],
      finished: true,
    }
  }

  return {
    cleanContent: (envelope.summary || '').trim(),
    toolCalls,
    finished: false,
  }
}

const USAGE_SECTION_TITLE_RE =
  /^(?:\d+\.\s*)?(?:usage|how\s+to\s+(?:use|run)|examples?|quick\s*start|cara\s+(?:pakai|menggunakan|menjalankan)|contoh(?:\s+(?:penggunaan|pemakaian))?)\b/i

export function isDocumentationHeading(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed) return false
  const headingMatch = trimmed.match(/^#{1,6}\s+(.+)$/)
  if (headingMatch) {
    return USAGE_SECTION_TITLE_RE.test(headingMatch[1].trim())
  }
  const boldMatch = trimmed.match(/^\*\*([^*]+?):?\*\*:?$/)
  if (boldMatch) {
    return USAGE_SECTION_TITLE_RE.test(boldMatch[1].trim())
  }
  const labelMatch = trimmed.match(/^([A-Za-z0-9 _-]{3,40}):$/)
  if (labelMatch) {
    return USAGE_SECTION_TITLE_RE.test(labelMatch[1].trim())
  }
  return false
}

export function isExplicitRunDirective(line: string): boolean {
  const cleaned = line
    .trim()
    .replace(/^(?:\*\*|__)+|(?:\*\*|__)+$/g, '')
    .trim()
  return /^(?:Run|Execute|Jalankan)\s*:\s*$/i.test(cleaned)
}

export function extractInlineRunCommand(line: string): string {
  const stripped = line
    .trim()
    .replace(/^(?:>+\s*|[-*]\s+)+/, '')
    .replace(/^(?:\*\*|__)+/, '')
    .trim()
  const match = stripped.match(/^(?:Run|Execute|Jalankan)\s*:\s*(.+)$/i)
  if (!match) return ''
  let cmd = match[1]
    .trim()
    .replace(/^(?:\*\*|__)+/, '')
    .replace(/(?:\*\*|__)+$/, '')
    .trim()
  if (cmd.startsWith('`') && cmd.endsWith('`') && cmd.length >= 2 && !cmd.slice(1, -1).includes('`')) {
    cmd = cmd.slice(1, -1).trim()
  }
  if (!cmd || isPlaceholderOrUsageCommand(cmd)) return ''
  return cmd
}

export function hasInlineRunDirective(text: string): boolean {
  return text.split(/\r?\n/).some((line) => extractInlineRunCommand(line).length > 0)
}

const NON_BLOCKING_RUN_RE =
  /(?:-m\s+(?:py_compile|pytest|unittest)|--check\b|--help\b|-h\b|--version\b|\bpytest\b|\bunittest\b)/i
const GUI_LOOP_RE =
  /\b(?:tkinter|PyQt\d?|PySide\d?|wx\.App|pygame\.display)\b|tk\.Tk\s*\(|\.mainloop\s*\(/

export function isInteractiveGuiUsageBlock(cmd: string, codeBlocks: ExtractedBlock[]): boolean {
  const lines = cmd
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'))
  if (lines.length === 0) return false

  const scriptCalls = lines
    .map((l) => l.match(/^(?:python3?|node)\s+([^\s;|&]+\.(?:py|js|mjs|cjs))\b/i)?.[1])
    .filter((s): s is string => Boolean(s))
  if (scriptCalls.length >= 2 && new Set(scriptCalls).size < scriptCalls.length) {
    return true
  }

  const hasGuiCode = codeBlocks.some((b) => GUI_LOOP_RE.test(b.content))
  if (!hasGuiCode) return false

  for (const line of lines) {
    const runMatch = line.match(
      /^(?:(?:[A-Z_]+=\S+\s+)*(?:python3?|node))\s+([^\s;|&]+\.(?:py|js|mjs|cjs))(?:\s+(.*))?$/i,
    )
    if (runMatch && !NON_BLOCKING_RUN_RE.test(line)) {
      const scriptName = path.basename(runMatch[1]).toLowerCase()
      if (!/\btest\b/i.test(scriptName)) {
        return true
      }
    }
  }

  return false
}

function appendPatchOrWriteCalls(
  patchHunksByFile: Map<string, PatchHunk[]>,
  fileOrder: string[],
  fileWrites: { path: string; content: string }[],
  makeId: () => string,
): ToolCall[] {
  const toolCalls: ToolCall[] = []
  for (const filePath of fileOrder) {
    const hunks = patchHunksByFile.get(filePath)!
    if (hunks.length === 1) {
      toolCalls.push({
        id: makeId(),
        name: 'replace_file_content',
        arguments: {
          TargetFile: filePath,
          TargetContent: hunks[0].TargetContent,
          ReplacementContent: hunks[0].ReplacementContent,
        },
      })
    } else if (hunks.length > 1) {
      toolCalls.push({
        id: makeId(),
        name: 'apply_patch',
        arguments: {
          TargetFile: filePath,
          Edits: hunks,
        },
      })
    }
  }

  for (const fw of fileWrites) {
    toolCalls.push({
      id: makeId(),
      name: 'write_file',
      arguments: {
        TargetFile: fw.path,
        CodeContent: fw.content,
        Overwrite: true,
      },
    })
  }
  return toolCalls
}

export function extractDeterministicFileAndBashCalls(
  extraction: BlockExtractionResult,
  customTools?: CustomToolsConfig,
): ToolCall[] {
  let callSeq = 1
  const makeId = () => `det_${Date.now()}_${callSeq++}`
  const allowMutation = customTools?.enableFileMutation !== false
  const allowRun = customTools?.enableRunCommand !== false
  const allCodeBlocks = [...extraction.blocks.values()].filter((b) => b.type === 'code')

  let pendingFile = ''
  let inUsageSection = false
  let pendingRunDirective = false
  const patchHunksByFile = new Map<string, PatchHunk[]>()
  const fileOrder: string[] = []
  const fileWrites: { path: string; content: string }[] = []
  const readPaths: string[] = []
  const deletePaths: string[] = []
  const bashCommands: string[] = []
  const seenReads = new Set<string>()
  const seenDeletes = new Set<string>()
  const seenBash = new Set<string>()
  const pushBash = (cmd: string) => {
    if (!seenBash.has(cmd)) {
      seenBash.add(cmd)
      bashCommands.push(cmd)
    }
  }

  const { scopedSkeleton, hasActionsSection, allowedBlockIds } = sliceActionsSection(extraction.skeleton)

  for (const line of scopedSkeleton.split(/\r?\n/)) {
    const readDirective = extractExplicitReadDirective(line)
    if (readDirective) {
      if (!seenReads.has(readDirective)) {
        seenReads.add(readDirective)
        readPaths.push(readDirective)
      }
      pendingFile = ''
      continue
    }

    const deleteDirective = extractExplicitDeleteDirective(line)
    if (deleteDirective) {
      if (allowMutation && !seenDeletes.has(deleteDirective)) {
        seenDeletes.add(deleteDirective)
        deletePaths.push(deleteDirective)
      }
      pendingFile = ''
      continue
    }

    const fileDirective = extractExplicitFileDirective(line)
    if (fileDirective) {
      pendingFile = fileDirective
      inUsageSection = false
      continue
    }

    if (isDocumentationHeading(line)) {
      inUsageSection = true
      pendingRunDirective = false
      pendingFile = ''
      continue
    }

    if (/^#{1,6}\s+/.test(line.trim())) {
      inUsageSection = false
      pendingRunDirective = false
      pendingFile = ''
      continue
    }

    const inlineRun = extractInlineRunCommand(line)
    if (inlineRun) {
      if (allowRun && !isInteractiveGuiUsageBlock(inlineRun, allCodeBlocks)) {
        pushBash(inlineRun)
      }
      pendingFile = ''
      pendingRunDirective = false
      continue
    }

    if (isExplicitRunDirective(line)) {
      pendingRunDirective = true
      continue
    }

    const blockRe = /\[(BLOCK_\d+)\s+\(/g
    let blockMatch: RegExpExecArray | null
    while ((blockMatch = blockRe.exec(line)) !== null) {
      const block = extraction.blocks.get(blockMatch[1])
      if (!block) continue

      if (block.type === 'patch' && block.hunks?.length) {
        const targetFile = pendingFile || block.filePath || ''
        if (targetFile && allowMutation) {
          if (!patchHunksByFile.has(targetFile)) {
            patchHunksByFile.set(targetFile, [])
            fileOrder.push(targetFile)
          }
          patchHunksByFile.get(targetFile)!.push(...block.hunks)
        }
        pendingFile = ''
      } else if (block.type === 'code') {
        const targetFile = pendingFile || block.filePath || ''
        if (targetFile && allowMutation) {
          fileWrites.push({ path: targetFile, content: block.content })
        }
        pendingFile = ''
      } else if (block.type === 'bash') {
        const skipUsage = inUsageSection && !pendingRunDirective
        const skipGui = !pendingRunDirective && isInteractiveGuiUsageBlock(block.content, allCodeBlocks)
        if (allowRun && !skipUsage && !skipGui && !isPlaceholderOrUsageCommand(block.content)) {
          pushBash(block.content)
        }
        pendingFile = ''
        pendingRunDirective = false
      }
    }
  }

  // Salvage explicit `Run:` verification directives accidentally placed inside `## Report`
  // when `## Actions` is active (not `None`). Bare code/bash blocks inside `## Report` remain ignored.
  if (
    hasActionsSection &&
    allowRun &&
    !/^(?:[-*]\s*)?(?:none|tidak ada|n\/a)\.?$/i.test(scopedSkeleton.trim())
  ) {
    let reportInUsage = false
    let reportPendingRun = false
    for (const line of extraction.skeleton.split(/\r?\n/)) {
      if (isDocumentationHeading(line)) {
        reportInUsage = true
        reportPendingRun = false
        continue
      }
      if (/^#{1,6}\s+/.test(line.trim())) {
        reportInUsage = false
        reportPendingRun = false
        continue
      }
      if (reportInUsage) continue

      const inlineRun = extractInlineRunCommand(line)
      if (inlineRun) {
        if (!isInteractiveGuiUsageBlock(inlineRun, allCodeBlocks)) {
          pushBash(inlineRun)
        }
        reportPendingRun = false
        continue
      }
      if (isExplicitRunDirective(line)) {
        reportPendingRun = true
        continue
      }
      if (!reportPendingRun) continue

      const blockRe = /\[(BLOCK_\d+)\s+\(/g
      let blockMatch: RegExpExecArray | null
      let consumed = false
      while ((blockMatch = blockRe.exec(line)) !== null) {
        const blockId = blockMatch[1]
        if (allowedBlockIds.has(blockId)) continue
        const block = extraction.blocks.get(blockId)
        if (block && block.type === 'bash' && !isPlaceholderOrUsageCommand(block.content)) {
          pushBash(block.content)
          consumed = true
        }
      }
      if (consumed || line.trim().length > 0) {
        reportPendingRun = false
      }
    }
  }

  const toolCalls = appendPatchOrWriteCalls(patchHunksByFile, fileOrder, fileWrites, makeId)

  for (const rp of readPaths) {
    toolCalls.push({ id: makeId(), name: 'read_file', arguments: { AbsolutePath: rp } })
  }
  for (const dp of deletePaths) {
    toolCalls.push({ id: makeId(), name: 'delete_file', arguments: { TargetFile: dp } })
  }

  for (const cmd of bashCommands) {
    toolCalls.push({
      id: makeId(),
      name: 'run_command',
      arguments: { CommandLine: cmd },
    })
  }

  return toolCalls
}

function inferPathFromNearbyLines(recentLines: string[]): string {
  for (let i = recentLines.length - 1; i >= 0; i--) {
    const line = recentLines[i]
    const explicit = extractExplicitFileDirective(line)
    if (explicit) return explicit

    const tokenRe = /`([^`\r\n]+\.[a-zA-Z0-9]{1,10})`|\(([^()\s]+\.[a-zA-Z0-9]{1,10})\)|(?:Create|Save\s+to|Simpan\s+ke|Update|Edit)\s+([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]{1,10})/gi
    let m: RegExpExecArray | null
    const candidates: string[] = []
    while ((m = tokenRe.exec(line)) !== null) {
      const raw = (m[1] || m[2] || m[3] || '').trim()
      if (!raw || /^\d+\.\d+$/.test(raw) || /^https?:\/\//i.test(raw)) continue
      const sanitized = sanitizeDecodedPath(raw)
      if (sanitized) candidates.push(sanitized)
    }
    if (candidates.length > 0) {
      return candidates[candidates.length - 1]
    }
  }
  return ''
}

export function extractLooseFileBlocksFallback(
  extraction: BlockExtractionResult,
  customTools?: CustomToolsConfig,
): ToolCall[] {
  if (customTools?.enableFileMutation === false) return []
  let callSeq = 1
  const makeId = () => `loose_${Date.now()}_${callSeq++}`

  const patchHunksByFile = new Map<string, PatchHunk[]>()
  const fileOrder: string[] = []
  const fileWrites: { path: string; content: string }[] = []
  let recentLines: string[] = []

  for (const line of extraction.skeleton.split(/\r?\n/)) {
    const blockRe = /\[(BLOCK_\d+)\s+\(/g
    let blockMatch: RegExpExecArray | null
    let matchedBlock = false

    while ((blockMatch = blockRe.exec(line)) !== null) {
      matchedBlock = true
      const block = extraction.blocks.get(blockMatch[1])
      if (!block) continue

      if (block.type === 'patch' && block.hunks?.length) {
        const targetFile = block.filePath || inferPathFromNearbyLines(recentLines)
        if (targetFile) {
          if (!patchHunksByFile.has(targetFile)) {
            patchHunksByFile.set(targetFile, [])
            fileOrder.push(targetFile)
          }
          patchHunksByFile.get(targetFile)!.push(...block.hunks)
        }
      } else if (block.type === 'code') {
        const targetFile = block.filePath || inferPathFromNearbyLines(recentLines)
        if (targetFile) {
          fileWrites.push({ path: targetFile, content: block.content })
        }
      }
    }

    if (matchedBlock) {
      recentLines = []
      continue
    }

    const trimmed = line.trim()
    if (trimmed) {
      recentLines.push(trimmed)
      if (recentLines.length > 3) recentLines.shift()
    }
  }

  return appendPatchOrWriteCalls(patchHunksByFile, fileOrder, fileWrites, makeId)
}

export function isDestructivePartialOverwrite(
  targetPath: string,
  newContent: string,
  existingContent: string,
  rawResponse: string,
): boolean {
  const existingLines = existingContent.split('\n').length
  const newLines = newContent.split('\n').length
  const ext = path.extname(targetPath).toLowerCase()

  // 1. HTML document overwritten with a non-HTML fragment (e.g. CSS or JS snippet)
  if (
    (ext === '.html' || ext === '.htm') &&
    /<!doctype\s+html|<html[\s>]/i.test(existingContent) &&
    !/<!doctype\s+html|<html[\s>]/i.test(newContent)
  ) {
    return true
  }

  // 2. Drastic shrinkage (>50% lines lost on a non-trivial existing file)
  if (existingLines >= 20 && newLines < existingLines * 0.5) {
    return true
  }

  // 3. Explicit partial-edit prose with smaller replacement snippet
  if (PARTIAL_EDIT_PROSE_RE.test(rawResponse) && existingLines >= 10 && newLines < existingLines * 0.85) {
    return true
  }

  return false
}

const PATCH_SYNTHESIZER_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    edits: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          TargetContent: { type: 'string' },
          ReplacementContent: { type: 'string' },
        },
        required: ['TargetContent', 'ReplacementContent'],
      },
    },
  },
  required: ['edits'],
}

const PATCH_SYNTHESIZER_SYSTEM_PROMPT = [
  'You are a surgical code patcher. You are given the EXACT current file content and a Web Chat response containing partial code snippets/instructions to update that file.',
  'Output JSON with "edits": an array of { "TargetContent", "ReplacementContent" } hunks.',
  'Rules:',
  '- Every TargetContent MUST be copied VERBATIM (exact characters, indentation, newlines) from the current file so an exact substring match succeeds.',
  '- Apply ALL requested snippet changes for this file (e.g. CSS, HTML, JS sections) as separate hunks in "edits".',
  '- Keep unrelated lines untouched. Never drop the rest of the file.',
].join('\n')

export type PatchSynthesizerFn = (input: {
  filePath: string
  existingContent: string
  rawResponse: string
  ollamaConfig?: OllamaConfig
  signal?: AbortSignal
}) => Promise<PatchHunk[]>

export const synthesizePatchWithLocalLlm: PatchSynthesizerFn = async ({
  filePath,
  existingContent,
  rawResponse,
  ollamaConfig,
  signal,
}) => {
  // Guard against huge files overflowing local context
  if (existingContent.length > 40_000) return []

  const userContent = [
    `Target file: ${filePath}`,
    '--- CURRENT FILE CONTENT ---',
    existingContent,
    '--- END CURRENT FILE CONTENT ---',
    '',
    '--- WEB CHAT INSTRUCTIONS & SNIPPETS ---',
    rawResponse.slice(0, 12_000),
    '--- END WEB CHAT INSTRUCTIONS & SNIPPETS ---',
  ].join('\n')

  const runAttempt = async (extraReminder?: string): Promise<PatchHunk[]> => {
    const res = await coordinatorChatStructured<{ edits?: PatchHunk[] }>({
      messages: [
        { role: 'system', content: PATCH_SYNTHESIZER_SYSTEM_PROMPT },
        {
          role: 'user',
          content: extraReminder ? `${userContent}\n\n${extraReminder}` : userContent,
        },
      ],
      schema: PATCH_SYNTHESIZER_SCHEMA,
      config: { ollama: ollamaConfig },
      signal,
    })

    if (!res.ok || !res.data || !Array.isArray(res.data.edits)) return []

    return res.data.edits.filter(
      (e) =>
        typeof e?.TargetContent === 'string' &&
        typeof e?.ReplacementContent === 'string' &&
        e.TargetContent.trim().length > 0 &&
        e.TargetContent !== e.ReplacementContent &&
        existingContent.includes(e.TargetContent),
    )
  }

  const first = await runAttempt()
  if (first.length > 0 || signal?.aborted) return first

  // 1x local hallucination recovery: retry once with explicit verbatim-substring reminder
  return runAttempt(
    'RETRY: Your previous edits did not match any exact substring of CURRENT FILE CONTENT. Copy 3-10 contiguous lines VERBATIM (exact spaces and newlines) from CURRENT FILE CONTENT into TargetContent.',
  )
}

export async function upgradePartialOverwritesToPatches(
  parsed: ParsedAssistantResponse,
  rawResponse: string,
  options: {
    workspaceRoot?: string
    ollamaConfig?: OllamaConfig
    signal?: AbortSignal
    patchSynthesizer?: PatchSynthesizerFn
  },
): Promise<ParsedAssistantResponse> {
  if (!options.workspaceRoot || parsed.toolCalls.length === 0) return parsed

  const synthesizer = options.patchSynthesizer ?? synthesizePatchWithLocalLlm
  const upgradedCalls: ToolCall[] = []
  const handledFiles = new Set<string>()
  let seq = 1

  for (const call of parsed.toolCalls) {
    if (call.name !== 'write_file') {
      upgradedCalls.push(call)
      continue
    }

    const rawPath = typeof call.arguments?.TargetFile === 'string' ? call.arguments.TargetFile : ''
    const newContent = typeof call.arguments?.CodeContent === 'string' ? call.arguments.CodeContent : ''
    if (!rawPath) continue

    const absPath = path.isAbsolute(rawPath)
      ? path.normalize(rawPath)
      : path.resolve(options.workspaceRoot, rawPath)

    if (handledFiles.has(absPath)) continue

    let existingContent: string | null = null
    try {
      if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
        existingContent = fs.readFileSync(absPath, 'utf8')
      }
    } catch {
      existingContent = null
    }

    if (
      existingContent === null ||
      !isDestructivePartialOverwrite(absPath, newContent, existingContent, rawResponse)
    ) {
      upgradedCalls.push(call)
      continue
    }

    handledFiles.add(absPath)
    const edits = await synthesizer({
      filePath: absPath,
      existingContent,
      rawResponse,
      ollamaConfig: options.ollamaConfig,
      signal: options.signal,
    })

    // Always read the file first so orchestrator's read-before-patch guard is satisfied
    // (and if synthesis produced 0 exact matches, fail closed by only reading the file).
    upgradedCalls.push({
      id: `synth_read_${Date.now()}_${seq++}`,
      name: 'read_file',
      arguments: { AbsolutePath: absPath },
    })

    if (edits.length === 1) {
      upgradedCalls.push({
        id: `synth_patch_${Date.now()}_${seq++}`,
        name: 'replace_file_content',
        arguments: {
          TargetFile: absPath,
          TargetContent: edits[0].TargetContent,
          ReplacementContent: edits[0].ReplacementContent,
        },
      })
    } else if (edits.length > 1) {
      upgradedCalls.push({
        id: `synth_patch_${Date.now()}_${seq++}`,
        name: 'apply_patch',
        arguments: {
          TargetFile: absPath,
          Edits: edits,
        },
      })
    }
  }

  return {
    ...parsed,
    toolCalls: upgradedCalls,
  }
}

async function finalizeDecodedResponse(
  parsed: ParsedAssistantResponse,
  extraction: BlockExtractionResult,
  rawResponse: string,
  options: {
    customTools: CustomToolsConfig
    workspaceRoot?: string
    ollamaConfig?: OllamaConfig
    signal?: AbortSignal
  },
): Promise<ParsedAssistantResponse> {
  const upgraded = await upgradePartialOverwritesToPatches(parsed, rawResponse, {
    workspaceRoot: options.workspaceRoot,
    ollamaConfig: options.ollamaConfig,
    signal: options.signal,
  })
  const hasCodeOrPatch = [...extraction.blocks.values()].some(
    (b) => b.type === 'code' || b.type === 'patch',
  )
  const hasFileMutationCall = upgraded.toolCalls.some(
    (c) => c.name === 'write_file' || c.name === 'replace_file_content' || c.name === 'apply_patch',
  )
  if (options.customTools.enableFileMutation !== false && hasCodeOrPatch && !hasFileMutationCall) {
    const rescuedCalls = extractLooseFileBlocksFallback(extraction, options.customTools)
    if (rescuedCalls.length > 0) {
      return upgradePartialOverwritesToPatches(
        { cleanContent: '', toolCalls: rescuedCalls, finished: false },
        rawResponse,
        {
          workspaceRoot: options.workspaceRoot,
          ollamaConfig: options.ollamaConfig,
          signal: options.signal,
        },
      )
    }
  }
  return upgraded
}

type StructuredChatFn = <T>(
  request: CoordinatorStructuredRequest,
) => Promise<CoordinatorStructuredResult<T>>

const INVALID_PATH_SENTINEL_RE = /^(?:undefined|null|none|n\/a|ignore_usage|execute_now)$/i
const EXTENSIONLESS_FILENAMES = new Set([
  'dockerfile',
  'makefile',
  'license',
  'readme',
  'procfile',
  'gemfile',
  'rakefile',
  'vagrantfile',
  'caddyfile',
  'justfile',
  'jenkinsfile',
  'brewfile',
  'cmakelists',
])

export function isValidDecodedFilePath(raw?: string): string {
  const clean = sanitizeDecodedPath(raw)
  if (!clean) return ''
  if (clean.endsWith('/') || clean.endsWith('\\')) return ''
  if (INVALID_PATH_SENTINEL_RE.test(clean)) return ''
  if (/[(){};<>]/.test(clean)) return ''
  if (/\s/.test(clean) && !/\.[a-z0-9]{1,8}$/i.test(clean)) return ''

  const base = path.posix.basename(clean.replace(/\\/g, '/'))
  if (!base) return ''
  // Reject bare language labels (e.g. "javascript", "python", "text")
  if (!clean.includes('/') && !clean.includes('\\') && KNOWN_CODE_LANGS.has(base.toLowerCase())) {
    return ''
  }
  // Reject metric/acronym tokens (e.g. "R@k", "MRR", "nDCG@6") and directory paths (e.g. "services/chatbot-worker/src")
  // by requiring either a dot (extension or dotfile like .env/.gitignore) or a known extensionless filename.
  const hasDot = base.includes('.') && base !== '.' && base !== '..'
  if (!hasDot && !EXTENSIONLESS_FILENAMES.has(base.toLowerCase())) {
    return ''
  }
  return clean
}

function classifyBashBlockDirectives(extraction: BlockExtractionResult): {
  docSkippedBash: Set<string>
  explicitRunBash: Set<string>
} {
  const docSkippedBash = new Set<string>()
  const explicitRunBash = new Set<string>()
  let inUsageSection = false
  let pendingRunDirective = false

  for (const line of extraction.skeleton.split(/\r?\n/)) {
    if (isDocumentationHeading(line)) {
      inUsageSection = true
      pendingRunDirective = false
      continue
    }
    if (/^#{1,6}\s+/.test(line.trim())) {
      inUsageSection = false
      pendingRunDirective = false
      continue
    }
    if (isExplicitRunDirective(line)) {
      pendingRunDirective = true
      continue
    }
    const blockRe = /\[(BLOCK_\d+)\s+\(/g
    let m: RegExpExecArray | null
    while ((m = blockRe.exec(line)) !== null) {
      const block = extraction.blocks.get(m[1])
      if (block?.type === 'bash') {
        if (pendingRunDirective) {
          explicitRunBash.add(block.id)
        } else if (inUsageSection) {
          docSkippedBash.add(block.id)
        }
        pendingRunDirective = false
      }
    }
  }
  return { docSkippedBash, explicitRunBash }
}

function hasSideReadOrDeleteSignal(skeleton: string): boolean {
  const hasVerb =
    /\b(?:hapus|delete|remove|buang|bersihkan|baca|membaca|periksa|read|inspect|kirim|butuh|perlu|terblokir|tersedia|tunjukkan|lihat|send|need|blocked|show|provide|share)\b/i.test(
      skeleton,
    )
  const hasPathLike = /`?[A-Za-z0-9_./-]+\.[a-z0-9]{1,6}`?/i.test(skeleton)
  return hasVerb && hasPathLike
}

function extractAllInlineRunCommands(skeleton: string, codeBlocks: ExtractedBlock[]): string[] {
  const out: string[] = []
  for (const line of skeleton.split(/\r?\n/)) {
    const cmd = extractInlineRunCommand(line)
    if (cmd && !isInteractiveGuiUsageBlock(cmd, codeBlocks)) {
      out.push(cmd)
    }
  }
  return out
}

const DIAGRAM_OR_TREE_BLOCK_RE = /(?:├──|└──|│\s|─►|──►|^\s*[A-Za-z0-9_./-]+\/\s*$)/m
const ELLIPSIS_LINE_RE = /^\s*(?:\.{3}|\/\/\s*\.{3}|#\s*\.{3})\s*$/m
const QUOTED_EXCERPT_PROSE_RE =
  /\b(?:faktanya|baris\s+\d|lines?\s+\d|excerpt|potongan|cuplikan|currently\s+in|found\s+in|existing\s+code|kode\s+(?:saat\s+ini|nyata))\b/i

function isNonFileDiagramBlock(block: ExtractedBlock): boolean {
  if (block.type !== 'code' || block.filePath) return false
  const lang = block.lang.toLowerCase()
  if (lang !== 'text' && lang !== 'txt' && lang !== 'plaintext' && lang !== 'ascii') return false
  return DIAGRAM_OR_TREE_BLOCK_RE.test(block.content)
}

function isQuotedOrEllipsisCodeBlock(block: ExtractedBlock, skeleton: string): boolean {
  if (block.type !== 'code' || block.filePath) return false
  const lines = skeleton.split(/\r?\n/)
  const token = `[${block.id} (`
  const lineIdx = lines.findIndex((l) => l.includes(token))
  // If an explicit `File:` directive appears right above the block, respect it.
  if (lineIdx > 0) {
    for (let j = lineIdx - 1; j >= Math.max(0, lineIdx - 3); j--) {
      if (extractExplicitFileDirective(lines[j])) return false
    }
  }
  if (ELLIPSIS_LINE_RE.test(block.content)) return true
  if (lineIdx > 0) {
    const contextLines: string[] = []
    for (let j = lineIdx - 1; j >= Math.max(0, lineIdx - 4); j--) {
      const t = lines[j].trim()
      if (!t) continue
      contextLines.push(t)
      if (contextLines.length >= 2) break
    }
    if (QUOTED_EXCERPT_PROSE_RE.test(contextLines.join(' '))) return true
  }
  return false
}

export async function decodeWithGatedNarrowDecoders(
  rawResponse: string,
  extraction: BlockExtractionResult,
  options: {
    userTask?: string
    customTools?: CustomToolsConfig
    backend?: CoordinatorBackend
    ollamaConfig?: OllamaConfig
    signal?: AbortSignal
    structuredChatFn?: StructuredChatFn
  } = {},
): Promise<{ ok: boolean; parsed?: ParsedAssistantResponse; error?: string; durationMs: number }> {
  const startedAt = Date.now()
  const customTools = options.customTools ?? DEFAULT_CUSTOM_TOOLS_CONFIG
  const allowMutation = customTools.enableFileMutation !== false
  const allowRun = customTools.enableRunCommand !== false
  const chatFn: StructuredChatFn = options.structuredChatFn ?? coordinatorChatStructured
  const config = { backend: options.backend ?? 'auto', ollama: options.ollamaConfig }

  const { scopedSkeleton, hasActionsSection, allowedBlockIds } = sliceActionsSection(extraction.skeleton)
  const effectiveSkeleton = hasActionsSection ? scopedSkeleton : extraction.skeleton
  const skeletonInput =
    effectiveSkeleton.length > 16_000
      ? `${effectiveSkeleton.slice(0, 12_000)}\n\n...[truncated prose]...\n\n${effectiveSkeleton.slice(-3_500)}`
      : effectiveSkeleton
  const taskLine = options.userTask?.trim() ? `User Task: ${options.userTask.trim().slice(0, 1_500)}\n` : ''

  const allBlocks = [...extraction.blocks.values()].filter(
    (b) => !hasActionsSection || allowedBlockIds.has(b.id),
  )
  const allCodeBlocks = allBlocks.filter((b) => b.type === 'code')
  const codeAndPatchIds = allBlocks
    .filter(
      (b) =>
        (b.type === 'code' || b.type === 'patch') &&
        !isNonFileDiagramBlock(b) &&
        !isQuotedOrEllipsisCodeBlock(b, effectiveSkeleton),
    )
    .map((b) => b.id)
  const allBashBlocks = allBlocks.filter((b) => b.type === 'bash')

  // Deterministic pre-filtering of bash blocks:
  // - Blocks with explicit `Run:` directive above them execute deterministically (0ms, no LLM needed)
  // - Blocks under usage headings, placeholders, or interactive GUI launches are skipped deterministically
  const { docSkippedBash, explicitRunBash } = classifyBashBlockDirectives({
    ...extraction,
    skeleton: effectiveSkeleton,
  })
  const deterministicRunBashBlocks = allBashBlocks.filter(
    (b) => explicitRunBash.has(b.id) && !isPlaceholderOrUsageCommand(b.content),
  )
  const candidateBashIds = allBashBlocks
    .filter(
      (b) =>
        !explicitRunBash.has(b.id) &&
        !docSkippedBash.has(b.id) &&
        !isPlaceholderOrUsageCommand(b.content) &&
        !isInteractiveGuiUsageBlock(b.content, allCodeBlocks),
    )
    .map((b) => b.id)

  // Always extract deterministic inline `Run:`, `Read:`, and `Delete:` commands across all branches (0ms)
  const inlineRuns = allowRun ? extractAllInlineRunCommands(effectiveSkeleton, allCodeBlocks) : []
  const explicitReads: string[] = []
  const explicitDeletes: string[] = []
  for (const line of effectiveSkeleton.split(/\r?\n/)) {
    const rp = extractExplicitReadDirective(line)
    if (rp && !explicitReads.includes(rp)) explicitReads.push(rp)
    const dp = extractExplicitDeleteDirective(line)
    if (allowMutation && dp && !explicitDeletes.includes(dp)) explicitDeletes.push(dp)
  }

  const toolCalls: ToolCall[] = []
  let seq = 1
  const makeId = () => `gated_${Date.now()}_${seq++}`

  // Branch 1: Response contains fenced code/patch and/or bash blocks
  if (codeAndPatchIds.length > 0 || allBashBlocks.length > 0) {
    // Gate 1: Narrow File-Path Mapper
    const filePromise =
      allowMutation && codeAndPatchIds.length > 0
        ? chatFn<{ files: Array<{ block_id: string; path: string }> }>({
            messages: [
              {
                role: 'system',
                content: [
                  'You are a file-path mapper. For EVERY listed code/patch BLOCK_ID in the Web Chat response, extract the exact target file path mentioned to CREATE or EDIT (strip "File:" prefix, markdown bold, or backticks).',
                  'If a code block is ONLY an illustrative example, tutorial snippet, or QUOTED evidence from an existing file (e.g. "Faktanya di index.ts baris 122-150:" in an audit report) rather than a proposed file write/edit, set "path" to "" (empty string). Never invent a filename.',
                  'Include each block_id at most once.',
                ].join('\n'),
              },
              {
                role: 'user',
                content: `${taskLine}Code/patch blocks to map: ${codeAndPatchIds.join(', ')}\n\n=== WEB CHAT RESPONSE ===\n${skeletonInput}`,
              },
            ],
            schema: {
              type: 'object',
              properties: {
                files: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      block_id: { type: 'string', enum: codeAndPatchIds },
                      path: { type: 'string' },
                    },
                    required: ['block_id', 'path'],
                  },
                },
              },
              required: ['files'],
            },
            config,
            signal: options.signal,
          })
        : Promise.resolve(null)

    // Gate 2: Pure Binary Bash Classifier (only on non-usage, non-placeholder bash blocks)
    // Prefer gemini-decision-1 (200 RPM, 0 output tokens) when in Gemini/auto mode;
    // fall back seamlessly to Flash-Lite / Ollama on error, missing key, or low confidence.
    const bashPromise =
      allowRun && candidateBashIds.length > 0
        ? (async (): Promise<
            CoordinatorStructuredResult<{ decisions: Array<{ block_id: string; action: 'execute_now' | 'ignore_usage' }> }>
          > => {
            if (config.backend !== 'ollama' && !options.structuredChatFn) {
              const questions: Record<string, DecisionQuestion> = {}
              for (const bid of candidateBashIds) {
                questions[bid] = {
                  type: 'choice',
                  instructions: `Should bash block [${bid}] be executed right now by the agent or ignored as documentation/usage?`,
                  criteria: {
                    execute_now:
                      'Dependency installation (pip/npm/apt/venv), build, typecheck, syntax check, grep/inspection, or test commands that should run right now.',
                    ignore_usage:
                      'Usage/documentation examples, dev servers (npm run dev), server launches (--port), interactive GUI launches, or commands with placeholders.',
                  },
                }
              }
              const dec = await callGeminiDecision({
                input: `${taskLine}Current OS platform: ${process.platform}.\n\n=== WEB CHAT RESPONSE ===\n${skeletonInput}`,
                questions,
                signal: options.signal,
              })
              if (dec.ok && dec.answers) {
                const decisions: Array<{ block_id: string; action: 'execute_now' | 'ignore_usage' }> = []
                let allConfident = true
                for (const bid of candidateBashIds) {
                  const ans = dec.answers[bid]
                  if (
                    !ans ||
                    (ans.choice !== 'execute_now' && ans.choice !== 'ignore_usage') ||
                    (typeof ans.confidence === 'number' && ans.confidence < 0.7)
                  ) {
                    allConfident = false
                    break
                  }
                  decisions.push({ block_id: bid, action: ans.choice })
                }
                if (allConfident && decisions.length === candidateBashIds.length) {
                  return {
                    ok: true,
                    data: { decisions },
                    provider: 'gemini',
                    model: 'gemini-decision-1',
                    durationMs: dec.durationMs,
                  }
                }
              }
            }

            return chatFn<{ decisions: Array<{ block_id: string; action: 'execute_now' | 'ignore_usage' }> }>({
              messages: [
                {
                  role: 'system',
                  content: [
                    'You are a bash-block classifier. For EVERY listed bash BLOCK_ID, decide:',
                    '- "execute_now": dependency installation (pip/npm/apt/venv), build, typecheck, syntax check, or test commands that should run right now.',
                    '- "ignore_usage": usage/documentation examples, dev servers (`npm run dev`), server launches (`--port`), interactive GUI launches, or commands with placeholders.',
                    'Include each block_id at most once.',
                  ].join('\n'),
                },
                {
                  role: 'user',
                  content: `${taskLine}Current OS platform: ${process.platform}.\nBash blocks to classify: ${candidateBashIds.join(', ')}\n\n=== WEB CHAT RESPONSE ===\n${skeletonInput}`,
                },
              ],
              schema: {
                type: 'object',
                properties: {
                  decisions: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        block_id: { type: 'string', enum: candidateBashIds },
                        action: { type: 'string', enum: ['execute_now', 'ignore_usage'] },
                      },
                      required: ['block_id', 'action'],
                    },
                  },
                },
                required: ['decisions'],
              },
              config,
              signal: options.signal,
            })
          })()
        : Promise.resolve(null)

    // Gate 3: Side-Action Extractor (only when prose signals extra read/delete actions alongside code blocks)
    const sidePromise = hasSideReadOrDeleteSignal(skeletonInput)
      ? chatFn<{ read_paths: string[]; delete_paths: string[] }>({
          messages: [
            {
              role: 'system',
              content: [
                'Extract ONLY additional workspace file paths that the assistant explicitly asks to READ/INSPECT/SEND or DELETE in prose (NOT the files being written as code blocks).',
                '- read_paths: files the assistant says it needs to read, inspect, or asks the user to send/provide because it is blocked (e.g. "perlu membaca X", "Silakan kirim file berikut: X", "perlu X", "read X"). Empty [] if none.',
                '- delete_paths: files the assistant explicitly asks to delete/remove (e.g. "hapus X", "delete X"). Empty [] if none.',
                'Do NOT include files that have [BLOCK_N] code blocks attached to them.',
              ].join('\n'),
            },
            {
              role: 'user',
              content: `=== WEB CHAT RESPONSE ===\n${skeletonInput}`,
            },
          ],
          schema: {
            type: 'object',
            properties: {
              read_paths: { type: 'array', items: { type: 'string' } },
              delete_paths: { type: 'array', items: { type: 'string' } },
            },
            required: ['read_paths', 'delete_paths'],
          },
          config,
          signal: options.signal,
        })
      : Promise.resolve(null)

    const [fileRes, bashRes, sideRes] = await Promise.all([filePromise, bashPromise, sidePromise])

    const attempted = [fileRes, bashRes, sideRes].filter((r): r is NonNullable<typeof r> => r !== null)
    const anyOk = attempted.some((r) => r.ok)
    if (attempted.length > 0 && !anyOk && inlineRuns.length === 0 && deterministicRunBashBlocks.length === 0) {
      const firstErr = attempted.find((r) => !r.ok)?.error || 'Local LLM decoder returned no data'
      return { ok: false, error: firstErr, durationMs: Date.now() - startedAt }
    }

    // Deterministic validator + 1x conditional repair for invalid file paths from Gate 1
    let fileMappings = fileRes?.ok && Array.isArray(fileRes.data?.files) ? fileRes.data.files : []
    const invalidEntries = fileMappings.filter(
      (f) => typeof f.path === 'string' && f.path.trim() !== '' && !isValidDecodedFilePath(f.path),
    )
    if (invalidEntries.length > 0 && !options.signal?.aborted) {
      const repair = await chatFn<{ files: Array<{ block_id: string; path: string }> }>({
        messages: [
          {
            role: 'system',
            content:
              'Fix the invalid file paths. Return valid relative file paths from the response, or "" if the block is only a tutorial example with no filename.',
          },
          {
            role: 'user',
            content: `Previous invalid entries: ${JSON.stringify(invalidEntries)}\nBlocks: ${codeAndPatchIds.join(', ')}\n\n=== WEB CHAT RESPONSE ===\n${skeletonInput}`,
          },
        ],
        schema: {
          type: 'object',
          properties: {
            files: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  block_id: { type: 'string', enum: codeAndPatchIds },
                  path: { type: 'string' },
                },
                required: ['block_id', 'path'],
              },
            },
          },
          required: ['files'],
        },
        config,
        signal: options.signal,
      })
      if (repair.ok && Array.isArray(repair.data?.files)) {
        fileMappings = repair.data.files
      }
    }

    const writtenPaths = new Set<string>()
    const seenFileBlocks = new Set<string>()
    const patchHunksByFile = new Map<string, PatchHunk[]>()
    const patchFileOrder: string[] = []
    const fileWrites: { path: string; content: string }[] = []

    for (const item of fileMappings) {
      const normalizedId = String(item.block_id || '').trim().toUpperCase().replace(/^BLOCK(\d+)$/, 'BLOCK_$1')
      if (!normalizedId || seenFileBlocks.has(normalizedId)) continue
      const block = extraction.blocks.get(normalizedId)
      const p = isValidDecodedFilePath(item.path) || (block?.filePath ? isValidDecodedFilePath(block.filePath) : '')
      if (!block || !p) continue
      seenFileBlocks.add(normalizedId)
      writtenPaths.add(p)

      if (block.type === 'patch' && block.hunks?.length) {
        if (!patchHunksByFile.has(p)) {
          patchHunksByFile.set(p, [])
          patchFileOrder.push(p)
        }
        patchHunksByFile.get(p)!.push(...block.hunks)
      } else if (block.type === 'code') {
        fileWrites.push({ path: p, content: block.content })
      }
    }

    toolCalls.push(...appendPatchOrWriteCalls(patchHunksByFile, patchFileOrder, fileWrites, makeId))

    // Deterministic `Read:` / `Delete:` directives + Gate 3 side read/delete actions (excluding any file already written)
    const seenReads = new Set<string>()
    const seenDeletes = new Set<string>()
    for (const rp of explicitReads) {
      if (!writtenPaths.has(rp) && !seenReads.has(rp)) {
        seenReads.add(rp)
        toolCalls.push({ id: makeId(), name: 'read_file', arguments: { AbsolutePath: rp } })
      }
    }
    if (allowMutation) {
      for (const dp of explicitDeletes) {
        if (!writtenPaths.has(dp) && !seenDeletes.has(dp)) {
          seenDeletes.add(dp)
          toolCalls.push({ id: makeId(), name: 'delete_file', arguments: { TargetFile: dp } })
        }
      }
    }
    if (sideRes?.ok && sideRes.data) {
      for (const rp of sideRes.data.read_paths ?? []) {
        const p = isValidDecodedFilePath(rp)
        if (p && !writtenPaths.has(p) && !seenReads.has(p)) {
          seenReads.add(p)
          toolCalls.push({ id: makeId(), name: 'read_file', arguments: { AbsolutePath: p } })
        }
      }
      if (allowMutation) {
        for (const dp of sideRes.data.delete_paths ?? []) {
          const p = isValidDecodedFilePath(dp)
          if (p && !writtenPaths.has(p) && !seenDeletes.has(p)) {
            seenDeletes.add(p)
            toolCalls.push({ id: makeId(), name: 'delete_file', arguments: { TargetFile: p } })
          }
        }
      }
    }

    // Deterministic `Run:`-prefixed bash blocks + Gate 2 bash decisions
    const seenCmds = new Set<string>()
    const seenBashBlocks = new Set<string>()
    if (allowRun) {
      for (const block of deterministicRunBashBlocks) {
        seenBashBlocks.add(block.id)
        const trimmed = block.content.trim()
        if (trimmed && !seenCmds.has(trimmed)) {
          seenCmds.add(trimmed)
          toolCalls.push({ id: makeId(), name: 'run_command', arguments: { CommandLine: block.content } })
        }
      }
    }
    for (const item of bashRes?.ok && Array.isArray(bashRes.data?.decisions) ? bashRes.data.decisions : []) {
      const normalizedId = String(item.block_id || '').trim().toUpperCase().replace(/^BLOCK(\d+)$/, 'BLOCK_$1')
      if (!normalizedId || seenBashBlocks.has(normalizedId)) continue
      seenBashBlocks.add(normalizedId)
      if (item.action !== 'execute_now') continue
      const block = extraction.blocks.get(normalizedId)
      if (!block || block.type !== 'bash') continue
      if (
        docSkippedBash.has(block.id) ||
        isPlaceholderOrUsageCommand(block.content) ||
        isInteractiveGuiUsageBlock(block.content, allCodeBlocks)
      ) {
        continue
      }
      seenCmds.add(block.content.trim())
      toolCalls.push({ id: makeId(), name: 'run_command', arguments: { CommandLine: block.content } })
    }

    // Always append deterministic inline `Run:` commands (deduped)
    for (const cmd of inlineRuns) {
      if (!seenCmds.has(cmd)) {
        seenCmds.add(cmd)
        toolCalls.push({ id: makeId(), name: 'run_command', arguments: { CommandLine: cmd } })
      }
    }

    if (toolCalls.length === 0) {
      return {
        ok: true,
        parsed: { cleanContent: stripThinkingNoise(rawResponse), toolCalls: [], finished: true },
        durationMs: Date.now() - startedAt,
      }
    }
    return {
      ok: true,
      parsed: { cleanContent: '', toolCalls, finished: false },
      durationMs: Date.now() - startedAt,
    }
  }

  // Branch 2: No fenced blocks
  if (explicitReads.length > 0 || explicitDeletes.length > 0 || inlineRuns.length > 0) {
    for (const rp of explicitReads) {
      toolCalls.push({ id: makeId(), name: 'read_file', arguments: { AbsolutePath: rp } })
    }
    for (const dp of explicitDeletes) {
      toolCalls.push({ id: makeId(), name: 'delete_file', arguments: { TargetFile: dp } })
    }
    for (const cmd of inlineRuns) {
      toolCalls.push({ id: makeId(), name: 'run_command', arguments: { CommandLine: cmd } })
    }
    return {
      ok: true,
      parsed: { cleanContent: '', toolCalls, finished: false },
      durationMs: 0,
    }
  }

  // Gate 4: Narrow No-Block Intent Router
  const intentRes = await chatFn<{
    intent: 'run_commands' | 'read_files' | 'delete_files' | 'ask_user' | 'finish'
    commands?: string[]
    paths?: string[]
    question?: string
    options?: string[]
    summary?: string
  }>({
    messages: [
      {
        role: 'system',
        content: [
          'You classify a Web Chat assistant response that has NO fenced code blocks into ONE intent:',
          '- "run_commands": response lists shell command(s) to execute. Put EVERY exact command verbatim in `commands`.',
          '- "read_files": response asks to read/inspect specific workspace file(s) before editing. Put EVERY file path in `paths`.',
          '- "delete_files": response asks to delete/remove specific workspace file(s). Put EVERY file path in `paths`.',
          '- "ask_user": response asks the user a clarifying question and waits for input. Put question in `question`.',
          '- "finish": response is a pure explanation or final answer with no actions needed. Put concise summary in `summary`.',
        ].join('\n'),
      },
      {
        role: 'user',
        content: `${taskLine}=== WEB CHAT RESPONSE ===\n${skeletonInput}`,
      },
    ],
    schema: {
      type: 'object',
      properties: {
        intent: { type: 'string', enum: ['run_commands', 'read_files', 'delete_files', 'ask_user', 'finish'] },
        commands: { type: 'array', items: { type: 'string' } },
        paths: { type: 'array', items: { type: 'string' } },
        question: { type: 'string' },
        options: { type: 'array', items: { type: 'string' } },
        summary: { type: 'string' },
      },
      required: ['intent'],
    },
    config,
    signal: options.signal,
  })

  if (!intentRes.ok || !intentRes.data) {
    return {
      ok: false,
      error: intentRes.error || 'Local LLM decoder returned no data',
      durationMs: intentRes.durationMs,
    }
  }

  const d = intentRes.data
  if (d.intent === 'run_commands' && allowRun) {
    for (const cmd of d.commands ?? []) {
      const c = String(cmd || '').trim()
      if (c && rawResponse.includes(c) && !isPlaceholderOrUsageCommand(c)) {
        toolCalls.push({ id: makeId(), name: 'run_command', arguments: { CommandLine: c } })
      }
    }
    if (toolCalls.length > 0) {
      return { ok: true, parsed: { cleanContent: '', toolCalls, finished: false }, durationMs: Date.now() - startedAt }
    }
  } else if (d.intent === 'read_files') {
    for (const rawPath of d.paths ?? []) {
      const p = isValidDecodedFilePath(rawPath)
      if (p) toolCalls.push({ id: makeId(), name: 'read_file', arguments: { AbsolutePath: p } })
    }
    if (toolCalls.length > 0) {
      return { ok: true, parsed: { cleanContent: '', toolCalls, finished: false }, durationMs: Date.now() - startedAt }
    }
  } else if (d.intent === 'delete_files' && allowMutation) {
    for (const rawPath of d.paths ?? []) {
      const p = isValidDecodedFilePath(rawPath)
      if (p) toolCalls.push({ id: makeId(), name: 'delete_file', arguments: { TargetFile: p } })
    }
    if (toolCalls.length > 0) {
      return { ok: true, parsed: { cleanContent: '', toolCalls, finished: false }, durationMs: Date.now() - startedAt }
    }
  } else if (d.intent === 'ask_user') {
    const q = (d.question || stripThinkingNoise(rawResponse)).trim()
    const args: Record<string, any> = { Question: q }
    if (Array.isArray(d.options) && d.options.length > 0) args.Options = d.options
    toolCalls.push({ id: makeId(), name: 'ask_user', arguments: args })
    return { ok: true, parsed: { cleanContent: '', toolCalls, finished: false }, durationMs: Date.now() - startedAt }
  }

  return {
    ok: true,
    parsed: {
      cleanContent: (d.summary || stripThinkingNoise(rawResponse)).trim(),
      toolCalls: [],
      finished: true,
    },
    durationMs: Date.now() - startedAt,
  }
}

export const decodeWithLocalLlm: LocalDecoderFn = async (rawResponse, options = {}) => {
  const extraction = extractResponseBlocks(rawResponse)
  if (isExplicitFinishReply(rawResponse, extraction)) {
    const summary = stripThinkingNoise(rawResponse).replace(EXPLICIT_DONE_RE, '').trim()
    return {
      ok: true,
      parsed: {
        cleanContent: summary || 'Task complete.',
        toolCalls: [],
        finished: true,
      },
      durationMs: 0,
    }
  }

  const customTools = options.customTools ?? DEFAULT_CUSTOM_TOOLS_CONFIG

  // Deterministic fast-path: if `## Actions` is present with "None", finish immediately (0ms).
  const { scopedSkeleton, hasActionsSection, allowedBlockIds } = sliceActionsSection(extraction.skeleton)
  if (
    hasActionsSection &&
    allowedBlockIds.size === 0 &&
    !hasExplicitFileDirective(scopedSkeleton) &&
    !hasExplicitReadOrDeleteDirective(scopedSkeleton) &&
    !hasInlineRunDirective(scopedSkeleton) &&
    /^(?:[-*]\s*)?(?:none|tidak ada|n\/a)\.?$/i.test(scopedSkeleton.trim())
  ) {
    return {
      ok: true,
      parsed: {
        cleanContent: stripThinkingNoise(rawResponse),
        toolCalls: [],
        finished: true,
      },
      durationMs: 0,
    }
  }

  // Deterministic fast-path: if the reply already uses explicit `File: <path>` (including bold/heading variants),
  // `Read: <path>`, `Delete: <path>`, inline `Run: <cmd>` directives (with no mixed prose read/delete),
  // or fence metadata file paths, extract cleanly in 0ms.
  const effectiveSkeleton = hasActionsSection ? scopedSkeleton : extraction.skeleton
  const effectiveBlocks = [...extraction.blocks.values()].filter(
    (b) => !hasActionsSection || allowedBlockIds.has(b.id),
  )
  const hasExplicitDirectives =
    hasExplicitFileDirective(effectiveSkeleton) ||
    hasExplicitReadOrDeleteDirective(effectiveSkeleton) ||
    hasInlineRunDirective(effectiveSkeleton) ||
    effectiveSkeleton.split(/\r?\n/).some((line) => isExplicitRunDirective(line)) ||
    effectiveBlocks.some((b) => Boolean(b.filePath))
  const hasUnmarkedCodeBlocks = effectiveBlocks.some(
    (b) => (b.type === 'code' || b.type === 'patch') && !b.filePath,
  )
  const canUsePureDeterministicFastPath =
    hasExplicitDirectives &&
    (hasActionsSection ||
      !hasSideReadOrDeleteSignal(effectiveSkeleton) ||
      (!hasUnmarkedCodeBlocks && effectiveBlocks.length === 0))

  if (canUsePureDeterministicFastPath) {
    const deterministicCalls = extractDeterministicFileAndBashCalls(extraction, customTools)
    if (deterministicCalls.length > 0) {
      const safeParsed = await upgradePartialOverwritesToPatches(
        {
          cleanContent: '',
          toolCalls: deterministicCalls,
          finished: false,
        },
        rawResponse,
        {
          workspaceRoot: options.workspaceRoot,
          ollamaConfig: options.ollamaConfig,
          signal: options.signal,
        },
      )
      return {
        ok: true,
        parsed: safeParsed,
        durationMs: 0,
      }
    }
  }

  // Default decoder backend is `auto` (Gemini Flash-Lite when API key is configured,
  // seamlessly falling back to local Ollama). Set ABPP_DECODER_BACKEND=ollama|gemini to force.
  const rawBackendEnv = (process.env.ABPP_DECODER_BACKEND || '').trim().toLowerCase()
  const decoderBackend: CoordinatorBackend =
    rawBackendEnv === 'ollama' ? 'ollama' : rawBackendEnv === 'gemini' ? 'gemini' : 'auto'

  const gatedRes = await decodeWithGatedNarrowDecoders(rawResponse, extraction, {
    userTask: options.userTask,
    customTools,
    backend: decoderBackend,
    ollamaConfig: options.ollamaConfig,
    signal: options.signal,
  })

  if (!gatedRes.ok || !gatedRes.parsed) {
    return {
      ok: false,
      error: gatedRes.error || 'Local LLM decoder returned no data',
      durationMs: gatedRes.durationMs,
    }
  }

  const parsed = await finalizeDecodedResponse(
    gatedRes.parsed,
    extraction,
    rawResponse,
    {
      customTools,
      workspaceRoot: options.workspaceRoot,
      ollamaConfig: options.ollamaConfig,
      signal: options.signal,
    },
  )
  return {
    ok: true,
    parsed,
    durationMs: gatedRes.durationMs,
  }
}

const FOLLOW_UP_DECIDER_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    decision: { type: 'string', enum: ['finish', 'follow_up'] },
    summary: { type: 'string' },
    followUpPrompt: { type: 'string' },
  },
  required: ['decision'],
}

const FOLLOW_UP_DECIDER_SYSTEM_PROMPT = [
  'You are a local coordinator deciding the next step after local workspace tools finished executing.',
  'Choose decision="finish" when:',
  '- All requested file edits/scripts succeeded with no errors, AND no read/search/ask_user results still need to be sent back to Web Chat.',
  '- In "summary", write a clear, helpful final summary in the same language as the user: explain what was created/changed, how the program works, and how to use it (based on the Web Chat response and execution results).',
  'Choose decision="follow_up" when:',
  '- Any tool failed (error/non-zero exit), OR a read/search/ask_user tool returned information that Web Chat needs, OR environment/dependency versions need to be checked or fixed.',
  '- In "followUpPrompt", write a short, natural message directly to Web Chat reporting the actual run/verification output, error, file content, or user answer, and asking what to do next (e.g. fix the error or check dependency versions).',
  '- NEVER include robotic metadata like "Turn:", "Run State", or "### Tool Result:" in followUpPrompt.',
].join('\n')

const ALWAYS_FOLLOW_UP_TOOLS = new Set([
  'read_file',
  'read_file_full',
  'copy_file_to_chat',
  'grep_search',
  'glob',
  'list_directory',
  'ask_user',
  'git_status',
  'git_diff',
  'git_log',
  'gitnexus_query',
  'gitnexus_context',
  'read_skill',
  'check_capabilities',
  'read_process',
])

const FILE_READ_TOOL_NAMES = new Set(['read_file', 'read_file_full', 'copy_file_to_chat'])
const FILE_READ_CMD_RE =
  /(?:^|[;&|]\s*|do\s+)(?:cat|sed|head|tail|nl|bat)\b/i

export function isFileReadToolResult(result: ToolResult, call?: ToolCall): boolean {
  if (FILE_READ_TOOL_NAMES.has(result.name)) return true
  if (result.name === 'run_command') {
    const cmd = typeof call?.arguments?.CommandLine === 'string' ? call.arguments.CommandLine.trim() : ''
    if (cmd && FILE_READ_CMD_RE.test(cmd)) return true
  }
  return false
}

function truncateHeadTailText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  if (maxChars <= 80) return text.slice(0, maxChars)
  const marker = `\n... [truncated ${text.length - maxChars} chars] ...\n`
  const available = Math.max(40, maxChars - marker.length)
  const headLen = Math.ceil(available * 0.65)
  const tailLen = available - headLen
  return `${text.slice(0, headLen)}${marker}${text.slice(-tailLen)}`
}

const TOOL_SUMMARIZER_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
  },
  required: ['summary'],
}

const TOOL_SUMMARIZER_SYSTEM_PROMPT = [
  'You condense a verbose non-file tool output (test log, build output, find/grep listing, etc.) into its essential facts for a coding assistant.',
  'Rules:',
  '- Keep EVERY error message, failing test name, file path + line number, exit code, and key matched path/count verbatim.',
  '- Drop repetitive boilerplate, progress bars, duplicate stack frames, and passing noise.',
  `- Keep the condensed output concise (under ${MAX_NON_FILE_RESULT_CHARS} characters).`,
].join('\n')

async function summarizeLargeToolResult(
  result: ToolResult,
  call: ToolCall | undefined,
  options: {
    userTask?: string
    maxChars: number
    ollamaConfig?: OllamaConfig
    signal?: AbortSignal
    structuredChatFn?: StructuredChatFn
  },
): Promise<{ output: string; durationMs: number }> {
  const raw = (result.output || '').trim()
  if (raw.length <= options.maxChars) {
    return { output: raw, durationMs: 0 }
  }

  const chatFn: StructuredChatFn = options.structuredChatFn ?? coordinatorChatStructured
  const cmdLabel =
    result.name === 'run_command' && typeof call?.arguments?.CommandLine === 'string'
      ? ` (${call.arguments.CommandLine.trim().slice(0, 140)})`
      : ''
  const cappedInput = truncateHeadTailText(raw, 16_000)

  const res = await chatFn<{ summary?: string }>({
    messages: [
      { role: 'system', content: TOOL_SUMMARIZER_SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          options.userTask ? `User Task: ${options.userTask.slice(0, 500)}` : '',
          `Tool: ${result.name}${cmdLabel} | Status: ${result.isError ? 'error' : 'ok'}${result.exitCode !== undefined ? ` (exit ${result.exitCode})` : ''}`,
          `Original length: ${raw.length} chars. Condense to <= ${options.maxChars} chars:`,
          cappedInput,
        ]
          .filter(Boolean)
          .join('\n'),
      },
    ],
    schema: TOOL_SUMMARIZER_SCHEMA,
    config: { ollama: options.ollamaConfig },
    signal: options.signal,
  })

  const summarized = res.ok && typeof res.data?.summary === 'string' ? res.data.summary.trim() : ''
  if (summarized) {
    const bounded = summarized.length > options.maxChars
      ? truncateHeadTailText(summarized, options.maxChars)
      : summarized
    return {
      output: `[Ringkasan otomatis dari ${raw.length} karakter]\n${bounded}`,
      durationMs: res.durationMs,
    }
  }

  return {
    output: truncateHeadTailText(raw, options.maxChars),
    durationMs: res.durationMs,
  }
}

function applyWaterFillingBudget(entries: string[], maxTotalChars: number): string {
  const separator = '\n\n'
  const joined = entries.join(separator)
  if (joined.length <= maxTotalChars || entries.length === 0) return joined

  const sepBudget = separator.length * (entries.length - 1)
  const contentBudget = Math.max(200, maxTotalChars - sepBudget)

  // Water-filling: keep small entries 100% intact and only trim entries exceeding the fair share
  const allocations = new Array<number>(entries.length).fill(0)
  const remainingIndices = new Set<number>(entries.map((_, i) => i))
  let remainingBudget = contentBudget

  while (remainingIndices.size > 0) {
    const fairShare = Math.floor(remainingBudget / remainingIndices.size)
    let lockedAny = false
    for (const idx of [...remainingIndices]) {
      if (entries[idx].length <= fairShare) {
        allocations[idx] = entries[idx].length
        remainingBudget -= entries[idx].length
        remainingIndices.delete(idx)
        lockedAny = true
      }
    }
    if (!lockedAny) {
      for (const idx of remainingIndices) {
        allocations[idx] = Math.max(80, fairShare)
      }
      break
    }
  }

  return entries
    .map((entry, idx) =>
      entry.length <= allocations[idx] ? entry : truncateHeadTailText(entry, allocations[idx]),
    )
    .join(separator)
}

function formatSingleNaturalToolResult(
  r: ToolResult,
  call: ToolCall | undefined,
  bodyOverride?: string,
): string {
  const status = r.isError ? 'gagal' : 'berhasil'
  const body = (bodyOverride !== undefined ? bodyOverride : r.output || '').trim()
  const args = call?.arguments ?? {}

  if (r.name === 'run_command') {
    const cmd = typeof args.CommandLine === 'string' ? args.CommandLine.trim() : ''
    const cmdLabel = cmd ? ` \`${cmd.length > 120 ? `${cmd.slice(0, 120)}...` : cmd}\`` : ''
    return `Hasil jalankan command${cmdLabel} (${status}${r.exitCode !== undefined ? `, exit ${r.exitCode}` : ''}):\n${body || '(tidak ada output)'}`
  }
  if (r.name === 'ask_user') {
    return `Jawaban user:\n${body}`
  }
  if (r.name === 'read_file' || r.name === 'read_file_full') {
    const filePath = typeof args.AbsolutePath === 'string' ? args.AbsolutePath.trim() : ''
    const pathLabel = filePath ? ` \`${filePath}\`` : ''
    return `Isi file${pathLabel}:\n${body}`
  }
  const target =
    (typeof args.TargetFile === 'string' && args.TargetFile.trim()) ||
    (typeof args.DirectoryPath === 'string' && args.DirectoryPath.trim()) ||
    (typeof args.Path === 'string' && args.Path.trim()) ||
    (typeof args.Pattern === 'string' && args.Pattern.trim()) ||
    (typeof args.Query === 'string' && args.Query.trim()) ||
    ''
  const targetLabel = target ? ` \`${target}\`` : ''
  return `Hasil ${r.name}${targetLabel} (${status}):\n${body}`
}

export function formatNaturalToolResults(
  toolResults: ToolResult[],
  executedCalls?: ToolCall[],
): string {
  const callById = new Map<string, ToolCall>()
  for (const c of executedCalls ?? []) {
    callById.set(c.id, c)
  }

  return toolResults
    .map((r, idx) => {
      const call = callById.get(r.toolCallId) ?? executedCalls?.[idx]
      return formatSingleNaturalToolResult(r, call)
    })
    .join('\n\n')
}

export async function prepareNaturalToolResults(
  toolResults: ToolResult[],
  executedCalls?: ToolCall[],
  options: {
    userTask?: string
    maxNonFileChars?: number
    maxTurnChars?: number
    ollamaConfig?: OllamaConfig
    signal?: AbortSignal
    structuredChatFn?: StructuredChatFn
  } = {},
): Promise<{ text: string; durationMs: number }> {
  const maxNonFileChars = options.maxNonFileChars ?? MAX_NON_FILE_RESULT_CHARS
  const maxTurnChars = options.maxTurnChars ?? MAX_TURN_RESULTS_CHARS
  const callById = new Map<string, ToolCall>()
  for (const c of executedCalls ?? []) {
    callById.set(c.id, c)
  }

  let totalDurationMs = 0
  const entries = await Promise.all(
    toolResults.map(async (r, idx) => {
      const call = callById.get(r.toolCallId) ?? executedCalls?.[idx]
      const rawBody = (r.output || '').trim()

      // File-reading results (read_file, cat, sed, head, tail) stay 100% verbatim;
      // non-file results exceeding maxNonFileChars (2,000) are condensed by the local LLM.
      if (!isFileReadToolResult(r, call) && rawBody.length > maxNonFileChars) {
        const summarized = await summarizeLargeToolResult(r, call, {
          userTask: options.userTask,
          maxChars: maxNonFileChars,
          ollamaConfig: options.ollamaConfig,
          signal: options.signal,
          structuredChatFn: options.structuredChatFn,
        })
        totalDurationMs += summarized.durationMs
        return formatSingleNaturalToolResult(r, call, summarized.output)
      }

      return formatSingleNaturalToolResult(r, call)
    }),
  )

  return {
    text: applyWaterFillingBudget(entries, maxTurnChars),
    durationMs: totalDurationMs,
  }
}

export const decideFollowUpWithLocalLlm: LocalFollowUpDeciderFn = async ({
  userTask,
  webChatResponse,
  executedCalls,
  toolResults,
  ollamaConfig,
  signal,
}) => {
  const anyError = toolResults.some((r) => r.isError)
  const hasInfoTool = executedCalls.some((c) => ALWAYS_FOLLOW_UP_TOOLS.has(c.name))
  const ranVerification = executedCalls.some(
    (c) => c.name === 'run_command' && isVerificationCommand(String(c.arguments?.CommandLine ?? '')),
  )
  const onlyNonVerificationRun =
    executedCalls.length > 0 &&
    executedCalls.every((c) => c.name === 'run_command') &&
    !ranVerification

  const prepared = await prepareNaturalToolResults(toolResults, executedCalls, {
    userTask,
    ollamaConfig,
    signal,
  })
  const fullResultsText = prepared.text

  // Deterministic short-circuit: whenever we know Web Chat must see the tool output
  // (error, inspection/read/search/ask_user, or non-verification command like ls/cat/find),
  // return the exact labeled results directly without risking LLM follow-up hallucination.
  if (anyError || hasInfoTool || onlyNonVerificationRun) {
    return {
      ok: true,
      data: {
        decision: 'follow_up',
        followUpPrompt: fullResultsText,
      },
      durationMs: prepared.durationMs,
    }
  }

  const userPayload = [
    `Permintaan user: ${userTask || '(tidak disebutkan)'}`,
    `Ringkasan/balasan Web Chat:\n${stripThinkingNoise(webChatResponse).slice(0, 3_000)}`,
    `Hasil eksekusi lokal:\n${fullResultsText.slice(0, 6_000)}`,
  ].join('\n\n')

  const res = await coordinatorChatStructured<LocalFollowUpDecision>({
    messages: [
      { role: 'system', content: FOLLOW_UP_DECIDER_SYSTEM_PROMPT },
      { role: 'user', content: userPayload },
    ],
    schema: FOLLOW_UP_DECIDER_SCHEMA,
    config: { ollama: ollamaConfig },
    signal,
  })

  if (!res.ok || !res.data) {
    // Graceful fallback if coordinator LLM is unreachable
    if (ranVerification) {
      return {
        ok: true,
        data: {
          decision: 'finish',
          summary: stripThinkingNoise(webChatResponse).slice(0, 2_000) || 'Perubahan selesai dan terverifikasi.',
        },
        durationMs: res.durationMs + prepared.durationMs,
      }
    }
    return {
      ok: true,
      data: {
        decision: 'follow_up',
        followUpPrompt: fullResultsText,
      },
      durationMs: res.durationMs + prepared.durationMs,
    }
  }

  if (res.data.decision === 'finish') {
    return {
      ok: true,
      data: {
        decision: 'finish',
        summary: (res.data.summary || '').trim() || stripThinkingNoise(webChatResponse).slice(0, 2_000) || 'Selesai.',
      },
      durationMs: res.durationMs + prepared.durationMs,
    }
  }

  const generated = (res.data.followUpPrompt || '').trim()
  return {
    ok: true,
    data: {
      decision: 'follow_up',
      followUpPrompt: generated || fullResultsText,
    },
    durationMs: res.durationMs + prepared.durationMs,
  }
}
