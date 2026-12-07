import fs from 'node:fs'
import path from 'node:path'
import type { DiffInfo, ToolResult } from '@shared/types'

export class FilesystemTools {
  /**
   * Read file content with optional startLine and endLine (1-indexed).
   */
  static readFile(toolCallId: string, filePath: string, startLine?: number, endLine?: number): ToolResult {
    try {
      if (!fs.existsSync(filePath)) {
        return {
          toolCallId,
          name: 'read_file',
          output: `Error: File not found: ${filePath}`,
          isError: true,
        }
      }

      const content = fs.readFileSync(filePath, 'utf-8')
      const lines = content.split('\n')

      let start = 1
      let end = lines.length

      if (startLine && startLine > 0) start = Math.min(startLine, lines.length)
      if (endLine && endLine >= start) end = Math.min(endLine, lines.length)

      const outputLines: string[] = []
      for (let i = start; i <= end; i++) {
        outputLines.push(`${i}: ${lines[i - 1]}`)
      }

      return {
        toolCallId,
        name: 'read_file',
        output: outputLines.join('\n'),
        isError: false,
      }
    } catch (err: any) {
      return {
        toolCallId,
        name: 'read_file',
        output: `Error reading file: ${err.message}`,
        isError: true,
      }
    }
  }

  /**
   * Compute additions and deletions between two strings.
   */
  static computeDiff(filePath: string, oldContent: string, newContent: string): DiffInfo {
    const oldLines = oldContent ? oldContent.split('\n') : []
    const newLines = newContent ? newContent.split('\n') : []

    let additions = 0
    let deletions = 0

    // Simple diff count: additions = max(0, newLines - oldLines)
    // For more accurate preview:
    const oldSet = new Set(oldLines)
    const newSet = new Set(newLines)

    for (const line of newLines) {
      if (!oldSet.has(line)) additions++
    }
    for (const line of oldLines) {
      if (!newSet.has(line)) deletions++
    }

    if (additions === 0 && deletions === 0 && oldContent !== newContent) {
      additions = newLines.length
      deletions = oldLines.length
    }

    return {
      filePath,
      oldContent,
      newContent,
      additions,
      deletions,
    }
  }

  /**
   * Preview a write_file action without modifying disk.
   */
  static previewWriteFile(filePath: string, newContent: string): DiffInfo {
    let oldContent = ''
    if (fs.existsSync(filePath)) {
      try {
        oldContent = fs.readFileSync(filePath, 'utf-8')
      } catch {
        // file unreadable
      }
    }
    return this.computeDiff(filePath, oldContent, newContent)
  }

  private static shadowBackups = new Map<string, string>()

  static getShadowBackup(filePath: string): string | undefined {
    return this.shadowBackups.get(filePath)
  }

  static restoreShadowBackup(filePath: string): boolean {
    const backup = this.shadowBackups.get(filePath)
    if (backup !== undefined) {
      fs.writeFileSync(filePath, backup, 'utf-8')
      return true
    }
    return false
  }

  private static writeAtomic(filePath: string, content: string): void {
    const dir = path.dirname(filePath)
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true })
    }
    const tmpPath = `${filePath}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`
    fs.writeFileSync(tmpPath, content, 'utf-8')
    try {
      fs.renameSync(tmpPath, filePath)
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath)
      } catch {
        // ignore cleanup error
      }
      throw err
    }
  }

  /**
   * Apply write_file to disk with safety guardrails against catastrophic truncation.
   */
  static writeFile(toolCallId: string, filePath: string, codeContent: string, overwrite: boolean = true): ToolResult {
    try {
      if (fs.existsSync(filePath) && !overwrite) {
        return {
          toolCallId,
          name: 'write_file',
          output: `Error: File already exists and overwrite is false: ${filePath}`,
          isError: true,
        }
      }

      // Reject directory targets before attempting atomic rename (prevents EISDIR & orphan .tmp files)
      if (fs.existsSync(filePath)) {
        try {
          const stats = fs.statSync(filePath)
          if (stats.isDirectory()) {
            return {
              toolCallId,
              name: 'write_file',
              output: `Error: Target path is a directory, not a file: ${filePath}`,
              isError: true,
            }
          }
          // If existing file is substantial (> 400 bytes) and incoming content is suspiciously small (< 100 bytes and < 15% of existing size)
          if (stats.size > 400 && codeContent.length < 100 && codeContent.length < stats.size * 0.15) {
            return {
              toolCallId,
              name: 'write_file',
              output: `Safety Guardrail: Overwrite rejected! Target file '${filePath}' is ${stats.size} bytes, but incoming CodeContent is only ${codeContent.length} bytes (likely truncated due to unescaped quotes in JSON). The existing file was NOT modified. Please re-send your complete code or use replace_file_content.`,
              isError: true,
            }
          }

          // Save shadow backup of previous version before overwriting
          const oldContent = fs.readFileSync(filePath, 'utf-8')
          this.shadowBackups.set(filePath, oldContent)
        } catch {
          // ignore stat error
        }
      }

      this.writeAtomic(filePath, codeContent)
      return {
        toolCallId,
        name: 'write_file',
        output: `Successfully wrote ${codeContent.length} bytes to ${filePath}`,
        isError: false,
      }
    } catch (err: any) {
      return {
        toolCallId,
        name: 'write_file',
        output: `Error writing file: ${err.message}`,
        isError: true,
      }
    }
  }

  /**
   * Tolerant search and replace supporting:
   * 1. Exact string match.
   * 2. CRLF/LF line-ending normalization.
   * 3. Indentation- and trailing whitespace-tolerant block matching.
   */
  static findAndReplaceTolerant(
    content: string,
    target: string,
    replacement: string,
    occurrence?: number,
  ): { newContent: string; oldMatched: string; matches: number } | null {
    const countOccurrences = (haystack: string, needle: string): number => {
      if (!needle) return 0
      let count = 0
      let index = 0
      while ((index = haystack.indexOf(needle, index)) !== -1) {
        count++
        index += needle.length
      }
      return count
    }

    const replaceNth = (haystack: string, needle: string, value: string, nth: number): string | null => {
      let index = 0
      for (let i = 1; ; i++) {
        index = haystack.indexOf(needle, index)
        if (index === -1) return null
        if (i === nth) {
          return haystack.slice(0, index) + value + haystack.slice(index + needle.length)
        }
        index += needle.length
      }
    }

    // 1. Exact match fast-path
    if (content.includes(target)) {
      const matches = countOccurrences(content, target)
      if (matches > 1 && occurrence === undefined) {
        return { newContent: content, oldMatched: target, matches }
      }
      const replaced = replaceNth(content, target, replacement, occurrence ?? 1)
      return replaced === null ? null : { newContent: replaced, oldMatched: target, matches }
    }

    // 2. CRLF/LF normalization
    const hasCrlf = content.includes('\r\n')
    const normContent = content.replace(/\r\n/g, '\n')
    const normTarget = target.replace(/\r\n/g, '\n')
    const normReplacement = replacement.replace(/\r\n/g, '\n')

    if (normContent.includes(normTarget)) {
      const matches = countOccurrences(normContent, normTarget)
      if (matches > 1 && occurrence === undefined) {
        return { newContent: content, oldMatched: target, matches }
      }
      const replacedNorm = replaceNth(normContent, normTarget, normReplacement, occurrence ?? 1)
      if (replacedNorm === null) return null
      const replaced = hasCrlf ? replacedNorm.replace(/\n/g, '\r\n') : replacedNorm
      return { newContent: replaced, oldMatched: target, matches }
    }

    // 3. Indentation & whitespace tolerance
    const contentLines = normContent.split('\n')
    const targetLines = normTarget.split('\n')

    if (targetLines.length === 0 || targetLines.every((l) => !l.trim())) return null

    // Trim trailing empty line from target if present
    while (targetLines.length > 1 && targetLines[targetLines.length - 1].trim() === '') {
      targetLines.pop()
    }

    // Collect every line block whose trimmed lines match the target's.
    const matchStarts: number[] = []
    for (let i = 0; i <= contentLines.length - targetLines.length; i++) {
      let matches = true
      for (let j = 0; j < targetLines.length; j++) {
        if (contentLines[i + j].trim() !== targetLines[j].trim()) {
          matches = false
          break
        }
      }
      if (matches) matchStarts.push(i)
    }

    if (matchStarts.length === 0) return null
    if (matchStarts.length > 1 && occurrence === undefined) {
      return { newContent: content, oldMatched: target, matches: matchStarts.length }
    }

    const i = matchStarts[Math.min((occurrence ?? 1) - 1, matchStarts.length - 1)]

    // Calculate indentation delta based on the first non-empty target line
    let deltaSpaces = 0
    for (let j = 0; j < targetLines.length; j++) {
      if (targetLines[j].trim()) {
        const contentIndent = contentLines[i + j].match(/^\s*/)?.[0].length ?? 0
        const targetIndent = targetLines[j].match(/^\s*/)?.[0].length ?? 0
        deltaSpaces = contentIndent - targetIndent
        break
      }
    }

    // Adjust replacement lines by deltaSpaces
    const replacementLines = normReplacement.split('\n')
    const adjustedReplacementLines = replacementLines.map((line) => {
      if (!line.trim()) return line
      if (deltaSpaces > 0) {
        return ' '.repeat(deltaSpaces) + line
      } else if (deltaSpaces < 0) {
        const cut = Math.min(-deltaSpaces, line.match(/^\s*/)?.[0].length ?? 0)
        return line.slice(cut)
      }
      return line
    })

    const matchedOldLines = contentLines.slice(i, i + targetLines.length).join('\n')
    const newLines = [
      ...contentLines.slice(0, i),
      ...adjustedReplacementLines,
      ...contentLines.slice(i + targetLines.length),
    ]
    let replaced = newLines.join('\n')
    if (hasCrlf) replaced = replaced.replace(/\n/g, '\r\n')
    return { newContent: replaced, oldMatched: matchedOldLines, matches: matchStarts.length }
  }

  /**
   * Preview replace_file_content without modifying disk.
   */
  static previewReplaceFileContent(
    filePath: string,
    targetContent: string,
    replacementContent: string,
    occurrence?: number,
  ): { diff?: DiffInfo; error?: string } {
    if (!fs.existsSync(filePath)) {
      return { error: `File not found: ${filePath}` }
    }
    try {
      const oldContent = fs.readFileSync(filePath, 'utf-8')
      const result = this.findAndReplaceTolerant(oldContent, targetContent, replacementContent, occurrence)
      if (!result) {
        return { error: `Target content not found in ${filePath}` }
      }
      if (result.matches > 1 && occurrence === undefined) {
        const lines = this.matchLineNumbers(oldContent, targetContent)
        return {
          error: `Target content appears ${result.matches} times in ${filePath}${lines.length ? ` (lines ${lines.join(', ')})` : ''}. Pass "Occurrence" to choose one, or include more surrounding context.`,
        }
      }
      return { diff: this.computeDiff(filePath, oldContent, result.newContent) }
    } catch (err: any) {
      return { error: err.message }
    }
  }

  /** 1-based line numbers where an exact target block starts. */
  static matchLineNumbers(content: string, target: string): number[] {
    const lines: number[] = []
    if (!target) return lines
    const normalized = content.replace(/\r\n/g, '\n')
    const needle = target.replace(/\r\n/g, '\n')
    let index = 0
    while ((index = normalized.indexOf(needle, index)) !== -1) {
      lines.push(normalized.slice(0, index).split('\n').length)
      index += needle.length
    }
    return lines
  }

  /**
   * Apply replace_file_content to disk.
   */
  static replaceFileContent(
    toolCallId: string,
    filePath: string,
    targetContent: string,
    replacementContent: string,
    occurrence?: number,
  ): ToolResult {
    try {
      if (!fs.existsSync(filePath)) {
        return {
          toolCallId,
          name: 'replace_file_content',
          output: `Error: File not found: ${filePath}`,
          isError: true,
        }
      }

      const content = fs.readFileSync(filePath, 'utf-8')
      const result = this.findAndReplaceTolerant(content, targetContent, replacementContent, occurrence)
      if (!result) {
        return {
          toolCallId,
          name: 'replace_file_content',
          output: `Error: Target content was not found in ${filePath}. Check whitespace and line content.`,
          isError: true,
        }
      }

      if (result.matches > 1 && occurrence === undefined) {
        const lines = this.matchLineNumbers(content, targetContent)
        return {
          toolCallId,
          name: 'replace_file_content',
          output: `Error: Target content appears ${result.matches} times in ${filePath}${lines.length ? ` (lines ${lines.join(', ')})` : ''}. Pass "Occurrence": 1-${result.matches} to choose which one, or include more surrounding context.`,
          isError: true,
        }
      }

      // Save shadow backup before modifying
      this.shadowBackups.set(filePath, content)

      this.writeAtomic(filePath, result.newContent)

      return {
        toolCallId,
        name: 'replace_file_content',
        output: `Successfully replaced content in ${filePath}`,
        isError: false,
      }
    } catch (err: any) {
      return {
        toolCallId,
        name: 'replace_file_content',
        output: `Error replacing file content: ${err.message}`,
        isError: true,
      }
    }
  }

  /** Symbol outline for a source file (regex-based, language-light). */
  static readFileOutline(toolCallId: string, filePath: string): ToolResult {
    try {
      if (!fs.existsSync(filePath)) {
        return { toolCallId, name: 'read_file', output: `Error: File not found: ${filePath}`, isError: true }
      }
      const content = fs.readFileSync(filePath, 'utf-8')
      const lines = content.split('\n')
      const patterns = [
        /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)/,
        /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z0-9_$]+)/,
        /^\s*(?:export\s+)?interface\s+([A-Za-z0-9_$]+)/,
        /^\s*(?:export\s+)?type\s+([A-Za-z0-9_$]+)\s*=/,
        /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?\(/,
        /^\s*(?:export\s+)?enum\s+([A-Za-z0-9_$]+)/,
        /^\s*def\s+([A-Za-z0-9_]+)/,
        /^\s*class\s+([A-Za-z0-9_]+)/,
      ]
      const outline: string[] = []
      lines.forEach((line, index) => {
        for (const pattern of patterns) {
          const match = line.match(pattern)
          if (match) {
            outline.push(`${index + 1}: ${line.trim()}`)
            break
          }
        }
      })
      return {
        toolCallId,
        name: 'read_file',
        output: outline.length ? outline.join('\n') : '(no symbols found; read the file directly)',
        isError: false,
      }
    } catch (err: any) {
      return { toolCallId, name: 'read_file', output: `Error reading file: ${err.message}`, isError: true }
    }
  }

  /**
   * Apply a list of hunks to one file. Fails without writing if any hunk is
   * missing or ambiguous, so a multi-hunk patch is all-or-nothing.
   */
  static applyPatch(
    toolCallId: string,
    filePath: string,
    edits: { TargetContent: string; ReplacementContent: string; Occurrence?: number }[],
  ): ToolResult {
    try {
      if (!fs.existsSync(filePath)) {
        return { toolCallId, name: 'apply_patch', output: `Error: File not found: ${filePath}`, isError: true }
      }
      if (!Array.isArray(edits) || edits.length === 0) {
        return { toolCallId, name: 'apply_patch', output: 'Error: Edits must be a non-empty array.', isError: true }
      }

      const original = fs.readFileSync(filePath, 'utf-8')
      let content = original
      for (let i = 0; i < edits.length; i++) {
        const edit = edits[i]
        const result = this.findAndReplaceTolerant(
          content,
          edit.TargetContent ?? '',
          edit.ReplacementContent ?? '',
          edit.Occurrence,
        )
        if (!result) {
          return {
            toolCallId,
            name: 'apply_patch',
            output: `Error: patch hunk ${i + 1}/${edits.length} did not match ${filePath}. No changes were written.`,
            isError: true,
          }
        }
        if (result.matches > 1 && edit.Occurrence === undefined) {
          return {
            toolCallId,
            name: 'apply_patch',
            output: `Error: patch hunk ${i + 1}/${edits.length} matches ${result.matches} times in ${filePath}. Add "Occurrence" or more context. No changes were written.`,
            isError: true,
          }
        }
        content = result.newContent
      }

      this.shadowBackups.set(filePath, original)
      this.writeAtomic(filePath, content)
      return {
        toolCallId,
        name: 'apply_patch',
        output: `Applied ${edits.length} hunk(s) to ${filePath}`,
        isError: false,
      }
    } catch (err: any) {
      return { toolCallId, name: 'apply_patch', output: `Error applying patch: ${err.message}`, isError: true }
    }
  }

  /**
   * Apply hunks across multiple files atomically. All files are computed in
   * memory first; disk writes happen only after every hunk matches.
   */
  static multiEdit(
    toolCallId: string,
    edits: {
      TargetFile: string
      TargetContent: string
      ReplacementContent: string
      Occurrence?: number
    }[],
  ): ToolResult {
    try {
      if (!Array.isArray(edits) || edits.length === 0) {
        return { toolCallId, name: 'multi_edit', output: 'Error: Edits must be a non-empty array.', isError: true }
      }

      const originals = new Map<string, string>()
      const nextContent = new Map<string, string>()

      for (let i = 0; i < edits.length; i++) {
        const edit = edits[i]
        const filePath = edit.TargetFile
        if (!originals.has(filePath)) {
          if (!fs.existsSync(filePath)) {
            return {
              toolCallId,
              name: 'multi_edit',
              output: `Error: edit ${i + 1}/${edits.length} targets missing file ${filePath}. No changes were written.`,
              isError: true,
            }
          }
          originals.set(filePath, fs.readFileSync(filePath, 'utf-8'))
          nextContent.set(filePath, originals.get(filePath)!)
        }
        const result = this.findAndReplaceTolerant(
          nextContent.get(filePath)!,
          edit.TargetContent ?? '',
          edit.ReplacementContent ?? '',
          edit.Occurrence,
        )
        if (!result) {
          return {
            toolCallId,
            name: 'multi_edit',
            output: `Error: edit ${i + 1}/${edits.length} did not match ${filePath}. No changes were written.`,
            isError: true,
          }
        }
        if (result.matches > 1 && edit.Occurrence === undefined) {
          return {
            toolCallId,
            name: 'multi_edit',
            output: `Error: edit ${i + 1}/${edits.length} matches ${result.matches} times in ${filePath}. Add "Occurrence" or more context. No changes were written.`,
            isError: true,
          }
        }
        nextContent.set(filePath, result.newContent)
      }

      for (const [filePath, content] of nextContent) {
        this.shadowBackups.set(filePath, originals.get(filePath)!)
        this.writeAtomic(filePath, content)
      }
      return {
        toolCallId,
        name: 'multi_edit',
        output: `Applied ${edits.length} edit(s) across ${nextContent.size} file(s).`,
        isError: false,
      }
    } catch (err: any) {
      return { toolCallId, name: 'multi_edit', output: `Error applying edits: ${err.message}`, isError: true }
    }
  }

  static moveFile(toolCallId: string, source: string, target: string): ToolResult {
    try {
      if (!fs.existsSync(source)) {
        return { toolCallId, name: 'move_file', output: `Error: Source not found: ${source}`, isError: true }
      }
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.renameSync(source, target)
      return { toolCallId, name: 'move_file', output: `Moved ${source} -> ${target}`, isError: false }
    } catch (err: any) {
      return { toolCallId, name: 'move_file', output: `Error moving file: ${err.message}`, isError: true }
    }
  }

  static deleteFile(toolCallId: string, filePath: string): ToolResult {
    try {
      if (!fs.existsSync(filePath)) {
        return { toolCallId, name: 'delete_file', output: `Error: File not found: ${filePath}`, isError: true }
      }
      const stat = fs.statSync(filePath)
      if (stat.isDirectory()) {
        return { toolCallId, name: 'delete_file', output: `Error: ${filePath} is a directory.`, isError: true }
      }
      fs.unlinkSync(filePath)
      return { toolCallId, name: 'delete_file', output: `Deleted ${filePath}`, isError: false }
    } catch (err: any) {
      return { toolCallId, name: 'delete_file', output: `Error deleting file: ${err.message}`, isError: true }
    }
  }

  private static globToRegExp(pattern: string): RegExp {
    let out = ''
    for (let i = 0; i < pattern.length; i++) {
      const ch = pattern[i]
      if (ch === '*') {
        if (pattern[i + 1] === '*') {
          // `**/` matches zero or more directories, so `src/**/*.ts` also
          // matches `src/a.ts`, not only `src/nested/a.ts`.
          if (pattern[i + 2] === '/') {
            out += '(?:.*/)?'
            i += 2
          } else {
            out += '.*'
            i++
          }
        } else {
          out += '[^/]*'
        }
      } else if (ch === '?') {
        out += '[^/]'
      } else if (ch === '{') {
        const end = pattern.indexOf('}', i)
        if (end === -1) {
          out += '\\{'
        } else {
          out += `(?:${pattern.slice(i + 1, end).split(',').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`
          i = end
        }
      } else {
        out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
      }
    }
    return new RegExp(`^${out}$`)
  }

  /** Find files matching a glob, skipping vendor directories. */
  static globSearch(
    toolCallId: string,
    root: string,
    pattern: string,
    maxResults: number = 200,
  ): ToolResult {
    try {
      const matcher = this.globToRegExp(pattern.replace(/^\.\//, ''))
      const results: string[] = []
      const skip = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'release', '.next', 'coverage', '.turbo'])

      const walk = (dir: string, rel: string) => {
        if (results.length >= maxResults) return
        let entries: fs.Dirent[]
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true })
        } catch {
          return
        }
        for (const entry of entries) {
          if (results.length >= maxResults) return
          if (skip.has(entry.name)) continue
          const relPath = rel ? `${rel}/${entry.name}` : entry.name
          if (entry.isDirectory()) {
            walk(path.join(dir, entry.name), relPath)
          } else if (matcher.test(relPath)) {
            results.push(relPath)
          }
        }
      }

      walk(root, '')
      return {
        toolCallId,
        name: 'glob',
        output: results.length
          ? `${results.join('\n')}${results.length >= maxResults ? `\n[truncated at ${maxResults} results]` : ''}`
          : '(no files matched)',
        isError: false,
      }
    } catch (err: any) {
      return { toolCallId, name: 'glob', output: `Error searching files: ${err.message}`, isError: true }
    }
  }
}
