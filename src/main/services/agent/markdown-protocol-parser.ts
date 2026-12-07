import type { ThinkingBlock, ToolCall } from '@shared/types'
import type { ParsedAssistantResponse } from './parser'
import { normalizeToolName, normalizeParameterKeys } from './parser'

/**
 * Recognizes and parses the Markdown section protocol (derived from AnythingButProPlan):
 *
 *   ===Plan===
 *   - [ ] Step 1
 *   - [x] Step 2
 *   ======
 *
 *   ===Need=== (or ===Read===, or Read: <path>)
 *   path/to/extra/file.ts
 *   ======
 *
 *   ===Files===
 *   File: path/to/file.ts
 *   ```typescript
 *   <full content>
 *   ```
 *   File: path/to/patched.ts
 *   <<<<<<< SEARCH
 *   old code
 *   =======
 *   new code
 *   >>>>>>> REPLACE
 *   Delete: path/to/dead.ts
 *   ======
 *
 *   ===Explanation===
 *   <what changed and why>
 *   ======
 *
 *   ===Debug===
 *   ```bash
 *   npm test
 *   ```
 *   ======
 */

const SECTION_ALIASES: Record<string, string[]> = {
  Plan: ['plan', 'planning', 'tasks', 'todo', 'todos', 'step', 'steps'],
  Need: ['need', 'needs', 'read', 'reads', 'context', 'inspect', 'files to read', 'file to read'],
  Files: ['files', 'file changes', 'edits', 'patch', 'patches', 'modifications'],
  Explanation: ['explanation', 'summary', 'notes', 'description', 'why'],
  Debug: ['debug', 'verify', 'verification', 'tests', 'test commands', 'commands', 'command', 'run commands'],
}

export const SECTION_HEADER_REGEX =
  /^[ \t]*(?:[#*~-]*\s*(?:={1,}|#{1,6})\s*(?:Plan|Planning|Tasks|Todo|Need|Needs|Read|Reads|Context|Inspect|Files|Explanation|Summary|Notes|Description|Debug|Verify|Verification|Tests|Commands)\b|(?:\*\*)?(?:Plan|Need|Files|Explanation|Debug)\s*(?:==+|\*\*|:)[ \t]*$)/i

function sectionBody(raw: string, canonicalName: string): string | undefined {
  const aliases = SECTION_ALIASES[canonicalName] ?? [canonicalName.toLowerCase()]
  const aliasPattern = aliases.map((a) => a.replace(/ /g, '\\s+')).join('|')

  // Matches:
  // ===Files===, =Files=, # =Files=, ## Files, **=Files=**, ---Files---, Files:, === Files ===
  const openPattern = new RegExp(
    `^[ \\t]*(?:#{1,6}\\s*)?(?:\\*\\*\\s*)?(?:[=-]{1,}\\s*)?(?:${aliasPattern})\\b[^=\\r\\n]*(?:[=-]{1,})(?:\\s*\\*\\*)?[ \\t]*(?:\\r?\\n|$)|^[ \\t]*(?:#{1,6}\\s+|\\*\\*)(?:${aliasPattern})\\b[ \\t]*(?:\\*\\*)?(?::)?[ \\t]*(?:\\r?\\n|$)|^[ \\t]*(?:${aliasPattern})\\s*:[ \\t]*(?:\\r?\\n|$)`,
    'im',
  )

  const open = openPattern.exec(raw)
  if (!open) return undefined

  const rest = raw.slice(open.index + open[0].length)
  const lines = rest.split(/\r?\n/)

  let insideCodeFence: string | null = null
  let insideSearchBlock = false
  let endLineIndex = lines.length

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''

    if (!insideCodeFence && !insideSearchBlock) {
      if (
        SECTION_HEADER_REGEX.test(line) ||
        /^[ \t]*={3,}[ \t]*$/.test(line) ||
        /^[ \t]*-{3,}[ \t]*$/.test(line)
      ) {
        endLineIndex = i
        break
      }
    }

    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (fenceMatch) {
      const marker = fenceMatch[1] ?? ''
      if (insideCodeFence === null) {
        insideCodeFence = marker
      } else if (marker[0] === insideCodeFence[0] && marker.length >= insideCodeFence.length) {
        insideCodeFence = null
      }
    } else if (!insideCodeFence) {
      if (SEARCH_OPEN.test(line)) {
        insideSearchBlock = true
      } else if (SEARCH_CLOSE.test(line)) {
        insideSearchBlock = false
      }
    }
  }

  return lines.slice(0, endLineIndex).join('\n')
}

/**
 * Unwrap outer ```markdown ... ``` fence if it wraps the entire protocol response.
 */
export function unwrapOuterFence(raw: string): string {
  const trimmed = raw.trimStart()
  const opening = /^(`{3,}|~{3,})[^\r\n]*\r?\n/.exec(trimmed)
  if (!opening) return raw
  const marker = opening[1] ?? ''
  if (marker === '') return raw
  const bodyStart = opening[0].length
  const closer = new RegExp(
    `(?:^|\\r?\\n)\\${marker[0]}{${marker.length},}[ \\t]*(?:\\r?\\n)?[ \\t]*$`,
  ).exec(trimmed.slice(bodyStart))
  if (!closer) return raw
  const inner = trimmed.slice(bodyStart, bodyStart + closer.index)
  const hasProtocol = isMarkdownProtocol(inner)
  return hasProtocol ? inner : raw
}

const SEARCH_OPEN = /^[ \t]*<{4,}(?:\s*SEARCH\b)?/i
const SEARCH_SEP = /^[ \t]*={4,}\s*$/
const SEARCH_CLOSE = /^[ \t]*>{4,}(?:\s*REPLACE\b)?/i

const FILE_HEADER_PATTERN =
  /^[ \t]*(?:[-*+]\s+|\d+\.\s+)?(?:#{1,6}\s*)?(?:\*\*)?\s*(?:File|Filename|Path)\s*:\s*(.+?)\s*$/gim

const READ_HEADER_PATTERN =
  /^[ \t]*(?:[-*+]\s+|\d+\.\s+)?(?:#{1,6}\s*)?(?:\*\*)?\s*(?:Read|Need|Inspect)\s*:\s*(.+?)\s*$/gim

const DELETE_HEADER_PATTERN =
  /^[ \t]*(?:[-*+]\s+|\d+\.\s+)?(?:#{1,6}\s*)?(?:\*\*)?\s*(?:Delete|Remove|Drop)(?:\s+File)?\s*:\s*(.+?)\s*$/gim

export interface ExtractedCodeBlock {
  language: string | null
  content: string
  rawBlock: string
  startLine: number
  unterminated: boolean
}

export function extractCodeBlocks(raw: string): ExtractedCodeBlock[] {
  const blocks: ExtractedCodeBlock[] = []
  const opener = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/gm

  let opening = opener.exec(raw)
  while (opening) {
    const fence = opening[1] ?? ''
    const marker = fence[0] ?? '`'
    const info = (opening[2] ?? '').trim()
    const lineStart = opening.index
    const newlineIndex = raw.indexOf('\n', lineStart + opening[0].length)
    const contentStart = newlineIndex === -1 ? raw.length : newlineIndex + 1

    const closerPattern = new RegExp(`^ {0,3}\\${marker}{${fence.length},}[ \\t]*\\r?$`, 'gm')
    closerPattern.lastIndex = contentStart
    const closing = closerPattern.exec(raw)

    const contentEnd = closing ? closing.index : raw.length
    const blockEnd = closing ? closing.index + closing[0].length : raw.length
    const content = raw.slice(contentStart, contentEnd).replace(/\r?\n$/, '')

    const rawLanguage = info === '' ? null : (info.split(/\s+/)[0] ?? null)
    const language = rawLanguage?.replace(/^\(+/, '').replace(/\)+$/, '') || null

    blocks.push({
      language,
      content,
      rawBlock: raw.slice(lineStart, blockEnd),
      startLine: (raw.slice(0, lineStart).match(/\n/g) || []).length + 1,
      unterminated: closing === null,
    })

    opener.lastIndex = blockEnd
    opening = opener.exec(raw)
  }

  return blocks
}

function cleanPath(p: string): string {
  return p
    .replace(/^[-*+]\s+/, '')
    .replace(/^\d+\.\s+/, '')
    .replace(/^\[[ x>!]\]\s+/i, '')
    .replace(/[`*]/g, '')
    .replace(/^[('"<]+|[)'">;,]+$/g, '')
    .trim()
}

/**
 * Checks whether the raw string conforms to the Markdown protocol format.
 */
export function isMarkdownProtocol(raw: string): boolean {
  return (
    /^[ \t]*[-=~*#]*\s*={1,}\s*(?:Files|Plan|Need|Read|Explanation|Debug)\b/im.test(raw) ||
    /^[ \t]*#{1,6}\s*(?:Files|Plan|Need|Read|Explanation|Debug)\b/im.test(raw) ||
    /^[ \t]*(?:[-*+]\s+)?(?:#{1,6}\s*)?(?:File|Read|Delete)\s*:\s*[^\r\n]+/im.test(raw) ||
    (/<{4,}/i.test(raw) && />{4,}/i.test(raw))
  )
}

/**
 * Parse extra file info requests (===Need===, ===Read===, or Read: <path>).
 */
export function extractNeededFilePaths(raw: string): string[] {
  const needs: string[] = []
  const seen = new Set<string>()

  const add = (p: string) => {
    const cleaned = cleanPath(p)
    if (!cleaned || /^(?:none|n\/a|nothing|no|-)$/i.test(cleaned)) return
    if (/^(?:files?|paths?|read|need|inspect|extra|context)\b/i.test(cleaned) && !/[./\\]/.test(cleaned)) return
    if (!seen.has(cleaned)) {
      seen.add(cleaned)
      needs.push(cleaned)
    }
  }

  const needBody = sectionBody(raw, 'Need')
  if (needBody) {
    for (const line of needBody.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (trimmed && (/[./\\]/.test(trimmed) || !trimmed.includes(' '))) {
        add(trimmed)
      }
    }
  }

  // Also check inline Read: <path> or Need: <path>
  const readPattern = new RegExp(READ_HEADER_PATTERN.source, 'gim')
  let match: RegExpExecArray | null
  while ((match = readPattern.exec(raw)) !== null) {
    if (match[1]) add(match[1])
  }

  return needs
}

/**
 * Extract debug command lines (from ===Debug=== or ## Debug).
 */
export function extractDebugCommands(raw: string): string[] {
  const body = sectionBody(raw, 'Debug')
  const commands: string[] = []

  const addCmd = (cmd: string) => {
    const cleaned = cmd.trim().replace(/^\$\s+/, '').replace(/^>\s+/, '').trim()
    if (!cleaned || /^(?:none|n\/a|no)\.?$/i.test(cleaned)) return
    if (cleaned.startsWith('#') || cleaned.startsWith('//')) return
    if (/^(?:bash|sh|zsh|shell|terminal|cmd|powershell)$/i.test(cleaned)) return
    if (!commands.includes(cleaned)) {
      commands.push(cleaned)
    }
  }

  // 1. Try from Debug section if present
  if (body) {
    const codeBlocks = extractCodeBlocks(body)
    if (codeBlocks.length > 0) {
      for (const block of codeBlocks) {
        for (const line of block.content.split(/\r?\n/)) {
          addCmd(line)
        }
      }
    } else {
      // No code fences in Debug section: examine raw lines (e.g. Bash\ngit status -s)
      for (const rawLine of body.split(/\r?\n/)) {
        addCmd(rawLine)
      }
    }
  }

  // 2. Also check inline commands like "Command: npm test", "Run: npm test", "Bash: npm test"
  const inlinePattern = /^[ \t]*(?:Run|Execute|Command|Bash)\s*:\s*`?([^\r\n`]+)`?/gim
  let inlineMatch: RegExpExecArray | null
  while ((inlineMatch = inlinePattern.exec(raw)) !== null) {
    if (inlineMatch[1]) {
      addCmd(inlineMatch[1])
    }
  }

  return commands
}

export interface PatchPair {
  search: string
  replace: string
}

export interface PatchSection {
  path: string
  patches: PatchPair[]
  rawBlock: string
}

function getFilesSection(raw: string): string {
  const body = sectionBody(raw, 'Files')
  if (body !== undefined) return body

  // If no explicit Files section, take text excluding other sections
  const stopIndex = raw.search(SECTION_HEADER_REGEX)
  if (stopIndex !== -1) return raw.slice(0, stopIndex)
  return raw
}

export function extractSearchReplaceSections(raw: string): PatchSection[] {
  const sections: PatchSection[] = []
  const filesText = getFilesSection(raw)
  const lines = filesText.split(/\r?\n/)

  let currentPath: string | null = null
  let currentPatches: PatchPair[] = []
  let currentRawLines: string[] = []

  const flush = () => {
    if (currentPath && currentPatches.length > 0) {
      sections.push({
        path: currentPath,
        patches: currentPatches,
        rawBlock: currentRawLines.join('\n'),
      })
    }
    currentPath = null
    currentPatches = []
    currentRawLines = []
  }

  let i = 0
  while (i < lines.length) {
    const line = lines[i] ?? ''
    const fileMatch =
      /^[ \t]*(?:[-*+]\s+|\d+\.\s+)?(?:#{1,6}\s*)?(?:\*\*)?\s*(?:File|Filename|Path)\s*:\s*(.+?)\s*$/i.exec(
        line,
      ) ||
      /^[ \t]*(?:[-*+]\s+)?#{1,6}\s*`?([a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)+)`?[ \t]*$/i.exec(
        line,
      )
    if (fileMatch && fileMatch[1]) {
      flush()
      currentPath = cleanPath(fileMatch[1])
      currentRawLines.push(line)
      i++
      continue
    }

    if (SEARCH_OPEN.test(line)) {
      if (!currentPath) {
        // Look backwards a few lines in case File: was a bit earlier
        for (let b = i - 1; b >= Math.max(0, i - 6); b--) {
          const prev = lines[b]?.trim() ?? ''
          const m =
            /^(?:[-*+]\s+|\d+\.\s+)?(?:#{1,6}\s*)?(?:\*\*)?\s*(?:File|Filename|Path)\s*:\s*(.+?)\s*$/i.exec(
              prev,
            ) ||
            /^(?:[-*+]\s+)?#{1,6}\s*`?([a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)+)`?[ \t]*$/i.exec(
              prev,
            )
          if (m && m[1]) {
            currentPath = cleanPath(m[1])
            break
          }
        }
      }

      let sep = i + 1
      while (sep < lines.length && !SEARCH_SEP.test(lines[sep] ?? '')) {
        sep++
      }
      if (sep >= lines.length) break

      let close = sep + 1
      while (close < lines.length && !SEARCH_CLOSE.test(lines[close] ?? '')) {
        close++
      }
      if (close >= lines.length) break

      const search = lines.slice(i + 1, sep).join('\n')
      const replace = lines.slice(sep + 1, close).join('\n')
      currentPatches.push({ search, replace })
      currentRawLines.push(...lines.slice(i, close + 1))
      i = close + 1
      continue
    }

    if (currentPath) {
      currentRawLines.push(line)
    }
    i++
  }

  flush()
  return sections
}

/**
 * Pull full file blocks: File: <path> followed by fenced code block.
 */
export function extractFileFencedBlocks(raw: string): Array<{ path: string; block: ExtractedCodeBlock }> {
  const results: Array<{ path: string; block: ExtractedCodeBlock }> = []
  const filesText = getFilesSection(raw)
  const codeBlocks = extractCodeBlocks(filesText)

  for (const block of codeBlocks) {
    const blockStart = filesText.indexOf(block.rawBlock)
    if (blockStart === -1) continue

    const preceding = filesText.slice(0, blockStart)
    const lines = preceding.split(/\r?\n/)

    let foundPath: string | null = null
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6); i--) {
      const line = lines[i]?.trim() ?? ''
      if (line === '') continue
      const m =
        /^(?:[-*+]\s+|\d+\.\s+)?(?:#{1,6}\s*)?(?:\*\*)?\s*(?:File|Filename|Path)\s*:\s*(.+?)\s*$/i.exec(
          line,
        ) ||
        /^(?:[-*+]\s+)?#{1,6}\s*`?([a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)+)`?[ \t]*$/i.exec(
          line,
        )
      if (m && m[1]) {
        foundPath = cleanPath(m[1])
        break
      }
      if (line.startsWith('```') || line.startsWith('~~~') || SECTION_HEADER_REGEX.test(line)) break
    }

    if (foundPath) {
      results.push({
        path: foundPath,
        block,
      })
    }
  }

  return results
}

/**
 * Main parser: Parses Markdown protocol response into native ABPPAgent tool calls.
 * Returns null if the text does not contain markdown protocol structure.
 */
export function parseMarkdownProtocolResponse(rawText: string): ParsedAssistantResponse | null {
  if (!isMarkdownProtocol(rawText)) {
    return null
  }

  const unwrapped = unwrapOuterFence(rawText)
  const toolCalls: ToolCall[] = []
  let thinking: ThinkingBlock | undefined
  let cleanContent = ''
  let callIndex = 0

  // 1. Plan section
  const planBody = sectionBody(unwrapped, 'Plan')
  // 2. Explanation section
  const explanationBody = sectionBody(unwrapped, 'Explanation')

  const thoughtParts: string[] = []
  if (planBody && planBody.trim()) {
    thoughtParts.push(`Plan:\n${planBody.trim()}`)
  }
  if (explanationBody && explanationBody.trim() && !/^(?:none|n\/a)$/i.test(explanationBody.trim())) {
    thoughtParts.push(explanationBody.trim())
    cleanContent = explanationBody.trim()
  }
  if (thoughtParts.length > 0) {
    thinking = { content: thoughtParts.join('\n\n') }
  }

  // 3. Extra file info requests (===Need=== or Read: <path>)
  const neededPaths = extractNeededFilePaths(unwrapped)
  for (const path of neededPaths) {
    toolCalls.push({
      id: `call_${Date.now()}_read_${callIndex++}`,
      name: 'read_file',
      arguments: {
        AbsolutePath: path,
      },
      rawXml: `Read: ${path}`,
    })
  }

  // 4. File modifications (Search/Replace patches)
  const patchSections = extractSearchReplaceSections(unwrapped)
  const patchedPaths = new Set<string>()
  for (const section of patchSections) {
    patchedPaths.add(section.path)
    for (const patch of section.patches) {
      toolCalls.push({
        id: `call_${Date.now()}_patch_${callIndex++}`,
        name: 'replace_file_content',
        arguments: {
          TargetFile: section.path,
          TargetContent: patch.search,
          ReplacementContent: patch.replace,
        },
        rawXml: section.rawBlock,
      })
    }
  }

  // 5. Full file writes (File: <path>\n```...```)
  const fullFiles = extractFileFencedBlocks(unwrapped)
  for (const file of fullFiles) {
    // Avoid colliding with patch sections for the same file
    if (patchedPaths.has(file.path)) continue
    toolCalls.push({
      id: `call_${Date.now()}_write_${callIndex++}`,
      name: 'write_file',
      arguments: {
        TargetFile: file.path,
        CodeContent: file.block.content,
      },
      rawXml: file.block.rawBlock,
    })
  }

  // 6. File deletions (Delete: <path>)
  const delPattern = new RegExp(DELETE_HEADER_PATTERN.source, 'gim')
  let delMatch: RegExpExecArray | null
  while ((delMatch = delPattern.exec(unwrapped)) !== null) {
    const path = cleanPath(delMatch[1] ?? '')
    if (path) {
      toolCalls.push({
        id: `call_${Date.now()}_del_${callIndex++}`,
        name: 'delete_file',
        arguments: {
          TargetFile: path,
        },
        rawXml: `Delete: ${path}`,
      })
    }
  }

  // 7. Debug commands (===Debug=== or ## Debug)
  const debugCommands = extractDebugCommands(unwrapped)
  for (const cmd of debugCommands) {
    toolCalls.push({
      id: `call_${Date.now()}_dbg_${callIndex++}`,
      name: 'run_command',
      arguments: {
        CommandLine: cmd,
      },
      rawXml: cmd,
    })
  }

  // Check for truncation / unclosed code fences
  const unterminatedBlocks = extractCodeBlocks(unwrapped).filter((b) => b.unterminated)
  const truncated = unterminatedBlocks.length > 0

  // 8. Completion check:
  // If Files is explicitly 'None' or no files/patches/needs/debugs are requested
  const filesBody = sectionBody(unwrapped, 'Files')
  const filesNone = filesBody ? /^(?:none|n\/a|no changes|nothing)\.?$/i.test(filesBody.trim()) : false
  const isFinished =
    (filesNone || (toolCalls.length === 0 && !truncated)) &&
    neededPaths.length === 0 &&
    debugCommands.length === 0 &&
    (Boolean(explanationBody) ||
      /task (?:is )?(?:all )?(?:complete|finished|done)|audit complete|no (?:further|more) (?:changes|action)/i.test(
        unwrapped,
      ))

  if (isFinished) {
    return {
      cleanContent: cleanContent || 'Task completed.',
      thinking,
      toolCalls: [],
      finished: true,
      truncated,
    }
  }

  if (toolCalls.length === 0) {
    // Protocol was detected but no actionable tools or completion could be parsed
    return {
      cleanContent,
      thinking,
      toolCalls: [],
      formatError:
        'Parsed Markdown protocol response, but found no actionable File, Need, or Debug sections. Ensure file paths to inspect are listed under =Need=, file edits under =Files= (using File: <path>), or verification commands under =Debug=.',
      truncated,
    }
  }

  return {
    cleanContent,
    thinking,
    toolCalls,
    truncated,
  }
}
