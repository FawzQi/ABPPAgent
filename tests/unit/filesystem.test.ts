import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { FilesystemTools } from '../../src/main/services/tools/filesystem'

describe('FilesystemTools', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-test-'))
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('reads file with line numbers', () => {
    const filePath = path.join(tmpDir, 'test.txt')
    fs.writeFileSync(filePath, 'line one\nline two\nline three')

    const res = FilesystemTools.readFile('call_1', filePath, 1, 2)
    expect(res.isError).toBe(false)
    expect(res.output).toBe('1: line one\n2: line two')
  })

  it('computes diff additions and deletions', () => {
    const diff = FilesystemTools.computeDiff('file.ts', 'const a = 1;\nreturn a;', 'const a = 2;\nconst b = 3;\nreturn a + b;')
    expect(diff.additions).toBeGreaterThan(0)
    expect(diff.deletions).toBeGreaterThan(0)
    expect(diff.filePath).toBe('file.ts')
  })

  it('writes file and creates parent directories', () => {
    const nested = path.join(tmpDir, 'sub', 'folder', 'output.txt')
    const res = FilesystemTools.writeFile('call_w', nested, 'hello world', true)
    expect(res.isError).toBe(false)
    expect(fs.existsSync(nested)).toBe(true)
    expect(fs.readFileSync(nested, 'utf-8')).toBe('hello world')
  })

  it('replaces file content surgically', () => {
    const filePath = path.join(tmpDir, 'code.ts')
    fs.writeFileSync(filePath, 'function run() {\n  return false;\n}')

    const res = FilesystemTools.replaceFileContent('call_r', filePath, 'return false;', 'return true;')
    expect(res.isError).toBe(false)
    expect(fs.readFileSync(filePath, 'utf-8')).toBe('function run() {\n  return true;\n}')
  })

  it('rejects catastrophic truncation writes to protect existing files', () => {
    const filePath = path.join(tmpDir, 'Component.tsx')
    // Create an existing file of ~1000 bytes
    const largeOriginalCode = 'export function Component() {\n' + '  const x = 1;\n'.repeat(50) + '  return <div>OK</div>;\n}'
    fs.writeFileSync(filePath, largeOriginalCode)
    expect(fs.readFileSync(filePath, 'utf-8').length).toBeGreaterThan(500)

    // Attempt to overwrite with 25-byte fragment (like the failure trace)
    const res = FilesystemTools.writeFile('call_bad', filePath, 'import { useState } from ', true)
    expect(res.isError).toBe(true)
    expect(res.output).toContain('Safety Guardrail: Overwrite rejected!')

    // Verify existing file is completely intact!
    expect(fs.readFileSync(filePath, 'utf-8')).toBe(largeOriginalCode)
  })

  it('saves and restores shadow backups on valid overwrites', () => {
    const filePath = path.join(tmpDir, 'BackedUp.tsx')
    fs.writeFileSync(filePath, 'original version content that is important')

    // Valid overwrite
    FilesystemTools.writeFile('call_ok', filePath, 'new updated content that is also substantial', true)
    expect(fs.readFileSync(filePath, 'utf-8')).toBe('new updated content that is also substantial')

    // Shadow backup should hold the old version
    const backup = FilesystemTools.getShadowBackup(filePath)
    expect(backup).toBe('original version content that is important')

    // Restore shadow backup
    const restored = FilesystemTools.restoreShadowBackup(filePath)
    expect(restored).toBe(true)
    expect(fs.readFileSync(filePath, 'utf-8')).toBe('original version content that is important')
  })

  it('preserves literal dollar signs during replacement', () => {
    const filePath = path.join(tmpDir, 'script.sh')
    fs.writeFileSync(filePath, 'echo "TARGET"')

    FilesystemTools.replaceFileContent('call_dollar', filePath, '"TARGET"', '"$1 and $$ and $\'var\'"')
    expect(fs.readFileSync(filePath, 'utf-8')).toBe('echo "$1 and $$ and $\'var\'"')
  })

  it('saves shadow backup during replaceFileContent', () => {
    const filePath = path.join(tmpDir, 'ReplaceBackup.ts')
    fs.writeFileSync(filePath, 'const value = "initial";')

    FilesystemTools.replaceFileContent('call_rb', filePath, '"initial"', '"updated"')
    expect(fs.readFileSync(filePath, 'utf-8')).toBe('const value = "updated";')

    const backup = FilesystemTools.getShadowBackup(filePath)
    expect(backup).toBe('const value = "initial";')
  })

  it('tolerates CRLF and LF line ending differences in replaceFileContent', () => {
    const filePath = path.join(tmpDir, 'crlf.ts')
    fs.writeFileSync(filePath, 'line1\r\nline2\r\nline3')

    // Target uses standard LF \n
    const res = FilesystemTools.replaceFileContent('call_crlf', filePath, 'line2\nline3', 'newLine2\nnewLine3')
    expect(res.isError).toBe(false)
    expect(fs.readFileSync(filePath, 'utf-8')).toBe('line1\r\nnewLine2\r\nnewLine3')
  })

  it('tolerates indentation shift differences in replaceFileContent', () => {
    const filePath = path.join(tmpDir, 'indent.ts')
    // File has 4 spaces indentation
    fs.writeFileSync(filePath, 'function test() {\n    const a = 1;\n    const b = 2;\n    return a + b;\n}')

    // Target provided by LLM has 2 spaces indentation
    const target = '  const a = 1;\n  const b = 2;\n  return a + b;'
    const replacement = '  const a = 10;\n  const b = 20;\n  return a * b;'

    const res = FilesystemTools.replaceFileContent('call_indent', filePath, target, replacement)
    expect(res.isError).toBe(false)
    // Replacement should be adjusted to 4 spaces to match the file's indentation level
    expect(fs.readFileSync(filePath, 'utf-8')).toBe('function test() {\n    const a = 10;\n    const b = 20;\n    return a * b;\n}')
  })

  it('refuses an ambiguous replacement unless Occurrence is given', () => {
    const filePath = path.join(tmpDir, 'ambiguous.txt')
    fs.writeFileSync(filePath, 'foo\nbar\nfoo\n')

    const res = FilesystemTools.replaceFileContent('call_amb', filePath, 'foo', 'baz')
    expect(res.isError).toBe(true)
    expect(res.output).toContain('appears 2 times')
    expect(fs.readFileSync(filePath, 'utf-8')).toBe('foo\nbar\nfoo\n')
  })

  it('replaces the requested occurrence', () => {
    const filePath = path.join(tmpDir, 'occurrence.txt')
    fs.writeFileSync(filePath, 'foo\nbar\nfoo\n')

    const res = FilesystemTools.replaceFileContent('call_occ', filePath, 'foo', 'baz', 2)
    expect(res.isError).toBe(false)
    expect(fs.readFileSync(filePath, 'utf-8')).toBe('foo\nbar\nbaz\n')
  })

  it('applies multiple hunks atomically', () => {
    const filePath = path.join(tmpDir, 'patch.ts')
    fs.writeFileSync(filePath, 'const a = 1\nconst b = 2\nconst c = 3\n')

    const res = FilesystemTools.applyPatch('call_patch', filePath, [
      { TargetContent: 'const a = 1', ReplacementContent: 'const a = 10' },
      { TargetContent: 'const c = 3', ReplacementContent: 'const c = 30' },
    ])
    expect(res.isError).toBe(false)
    expect(fs.readFileSync(filePath, 'utf-8')).toBe('const a = 10\nconst b = 2\nconst c = 30\n')
  })

  it('writes nothing when any patch hunk fails', () => {
    const filePath = path.join(tmpDir, 'patch-fail.ts')
    const original = 'const a = 1\nconst b = 2\n'
    fs.writeFileSync(filePath, original)

    const res = FilesystemTools.applyPatch('call_patch_fail', filePath, [
      { TargetContent: 'const a = 1', ReplacementContent: 'const a = 10' },
      { TargetContent: 'DOES NOT EXIST', ReplacementContent: 'x' },
    ])
    expect(res.isError).toBe(true)
    expect(res.output).toContain('No changes were written')
    expect(fs.readFileSync(filePath, 'utf-8')).toBe(original)
  })

  it('applies a multi-file edit atomically and writes nothing on failure', () => {
    const a = path.join(tmpDir, 'a.ts')
    const b = path.join(tmpDir, 'b.ts')
    fs.writeFileSync(a, 'alpha\n')
    fs.writeFileSync(b, 'beta\n')

    const ok = FilesystemTools.multiEdit('call_multi', [
      { TargetFile: a, TargetContent: 'alpha', ReplacementContent: 'ALPHA' },
      { TargetFile: b, TargetContent: 'beta', ReplacementContent: 'BETA' },
    ])
    expect(ok.isError).toBe(false)
    expect(fs.readFileSync(a, 'utf-8')).toBe('ALPHA\n')
    expect(fs.readFileSync(b, 'utf-8')).toBe('BETA\n')

    const failed = FilesystemTools.multiEdit('call_multi_fail', [
      { TargetFile: a, TargetContent: 'ALPHA', ReplacementContent: 'A2' },
      { TargetFile: b, TargetContent: 'NOT THERE', ReplacementContent: 'B2' },
    ])
    expect(failed.isError).toBe(true)
    expect(fs.readFileSync(a, 'utf-8')).toBe('ALPHA\n')
    expect(fs.readFileSync(b, 'utf-8')).toBe('BETA\n')
  })

  it('moves and deletes files', () => {
    const source = path.join(tmpDir, 'source.txt')
    const target = path.join(tmpDir, 'nested', 'target.txt')
    fs.writeFileSync(source, 'payload')

    const moved = FilesystemTools.moveFile('call_move', source, target)
    expect(moved.isError).toBe(false)
    expect(fs.existsSync(source)).toBe(false)
    expect(fs.readFileSync(target, 'utf-8')).toBe('payload')

    const deleted = FilesystemTools.deleteFile('call_delete', target)
    expect(deleted.isError).toBe(false)
    expect(fs.existsSync(target)).toBe(false)
  })

  it('refuses to delete a directory', () => {
    const res = FilesystemTools.deleteFile('call_delete_dir', tmpDir)
    expect(res.isError).toBe(true)
    expect(res.output).toContain('is a directory')
  })

  it('finds files with glob patterns', () => {
    fs.mkdirSync(path.join(tmpDir, 'src', 'nested'), { recursive: true })
    fs.writeFileSync(path.join(tmpDir, 'src', 'a.ts'), '')
    fs.writeFileSync(path.join(tmpDir, 'src', 'nested', 'b.ts'), '')
    fs.writeFileSync(path.join(tmpDir, 'src', 'c.js'), '')

    const ts = FilesystemTools.globSearch('call_glob_ts', tmpDir, 'src/**/*.ts')
    expect(ts.isError).toBe(false)
    expect(ts.output).toContain('src/a.ts')
    expect(ts.output).toContain('src/nested/b.ts')
    expect(ts.output).not.toContain('c.js')

    const braces = FilesystemTools.globSearch('call_glob_brace', tmpDir, 'src/*.{ts,js}')
    expect(braces.output).toContain('src/a.ts')
    expect(braces.output).toContain('src/c.js')
    expect(braces.output).not.toContain('nested/b.ts')
  })

  it('produces a symbol outline instead of full contents', () => {
    const filePath = path.join(tmpDir, 'outline.ts')
    fs.writeFileSync(
      filePath,
      'export function alpha() {\n  return 1\n}\n\nexport class Beta {\n}\n',
    )
    const res = FilesystemTools.readFileOutline('call_outline', filePath)
    expect(res.isError).toBe(false)
    expect(res.output).toContain('1: export function alpha()')
    expect(res.output).toContain('Beta')
    expect(res.output).not.toContain('return 1')
  })
})
