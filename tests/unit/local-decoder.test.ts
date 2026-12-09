import fs from 'fs'
import os from 'os'
import path from 'path'
import { describe, it, expect, vi } from 'vitest'
import { DEFAULT_CUSTOM_TOOLS_CONFIG } from '@shared/types'
import {
  extractResponseBlocks,
  extractDeterministicFileAndBashCalls,
  extractLooseFileBlocksFallback,
  extractExplicitFileDirective,
  extractInlineRunCommand,
  buildDecoderUserPrompt,
  decodeWithLocalLlm,
  decodeWithGatedNarrowDecoders,
  decideFollowUpWithLocalLlm,
  formatNaturalToolResults,
  isFileReadToolResult,
  prepareNaturalToolResults,
  hydrateDecodedEnvelope,
  parseSearchReplaceHunks,
  parseUnifiedDiffHunks,
  isExplicitFinishReply,
  sanitizeDecodedPath,
  isValidDecodedFilePath,
  isPlaceholderOrUsageCommand,
  isDestructivePartialOverwrite,
  upgradePartialOverwritesToPatches,
} from '../../src/main/services/agent/local-decoder'
import { isLfmModel } from '../../src/main/services/local-llm/ollama-client'

describe('local-decoder reference-based extraction and hydration', () => {
  it('extracts code, patch, and bash blocks verbatim into BLOCK_n placeholders', () => {
    const raw = `File: src/parser.ts
\`\`\`typescript
export function parseLine(line: string): string[] {
  const re = /^"([^"\\\\]*)"\\s*:\\s*(.+)$/;
  return [line, re.source];
}
\`\`\`

File: src/app.ts
\`\`\`typescript
<<<<<<< SEARCH
const port = 3000
=======
const port = 8080
>>>>>>> REPLACE
\`\`\`

\`\`\`bash
npx tsc --noEmit
npm test
\`\`\``

    const ext = extractResponseBlocks(raw)
    expect(ext.blockOrder).toEqual(['BLOCK_1', 'BLOCK_2', 'BLOCK_3'])
    expect(ext.blocks.get('BLOCK_1')?.type).toBe('code')
    expect(ext.blocks.get('BLOCK_1')?.content).toContain(`const re = /^"([^"\\\\]*)"\\s*:\\s*(.+)$/;`)
    expect(ext.blocks.get('BLOCK_2')?.type).toBe('patch')
    expect(ext.blocks.get('BLOCK_2')?.hunks).toEqual([
      { TargetContent: 'const port = 3000', ReplacementContent: 'const port = 8080' },
    ])
    expect(ext.blocks.get('BLOCK_3')?.type).toBe('bash')
    expect(ext.blocks.get('BLOCK_3')?.content).toBe('npx tsc --noEmit\nnpm test')
    expect(ext.skeleton).toContain('[BLOCK_1 (typescript, 4 lines:')
    expect(ext.skeleton).toContain('[BLOCK_2 (patch, 1 hunk)]')
    expect(ext.skeleton).toContain('[BLOCK_3 (bash, 2 lines: "npx tsc --noEmit")]')
  })

  it('hydrates write_file, replace_file_content, apply_patch, and run_command with exact verbatim code', () => {
    const tsxCode = `export function Card() {\n  return <div className="x">{"a\\nb"}</div>\n}`
    const raw = `File: src/Card.tsx
\`\`\`tsx
${tsxCode}
\`\`\`

File: src/multi.ts
<<<<<<< SEARCH
const a = 1
=======
const a = 2
>>>>>>> REPLACE
<<<<<<< SEARCH
const b = 1
=======
const b = 2
>>>>>>> REPLACE

\`\`\`bash
npm run build
\`\`\``

    const ext = extractResponseBlocks(raw)
    // Note: bare SEARCH/REPLACE blocks outside fences are extracted individually
    expect(ext.blockOrder.length).toBe(4)

    const parsed = hydrateDecodedEnvelope(
      {
        intent: 'tool_calls',
        summary: 'Updated Card and multi.ts',
        actions: [
          { tool: 'write_file', path: '`src/Card.tsx`', block_id: 'BLOCK_1' },
          // Even if lfm3 mislabels a patch block as write_file, hydrator upgrades it safely
          { tool: 'write_file', path: 'src/multi.ts', block_id: 'BLOCK_3' },
          { tool: 'run_command', block_id: 'BLOCK_2' },
        ],
      },
      ext,
      raw,
    )

    expect(parsed.finished).toBe(false)
    expect(parsed.toolCalls).toHaveLength(3)
    expect(parsed.toolCalls[0].name).toBe('write_file')
    expect(parsed.toolCalls[0].arguments.TargetFile).toBe('src/Card.tsx')
    expect(parsed.toolCalls[0].arguments.CodeContent).toBe(tsxCode)
    expect(parsed.toolCalls[1].name).toBe('replace_file_content')
    expect(parsed.toolCalls[1].arguments).toEqual({
      TargetFile: 'src/multi.ts',
      TargetContent: 'const a = 1',
      ReplacementContent: 'const a = 2',
    })
    expect(parsed.toolCalls[2].name).toBe('run_command')
    expect(parsed.toolCalls[2].arguments.CommandLine).toBe('npm run build')
  })

  it('hydrates multi-hunk fenced patch into apply_patch', () => {
    const raw = `File: src/multi.ts
\`\`\`typescript
<<<<<<< SEARCH
const a = 1
=======
const a = 2
>>>>>>> REPLACE

<<<<<<< SEARCH
const b = 1
=======
const b = 2
>>>>>>> REPLACE
\`\`\``

    const ext = extractResponseBlocks(raw)
    expect(parseSearchReplaceHunks(raw)).toHaveLength(2)
    const parsed = hydrateDecodedEnvelope(
      {
        intent: 'tool_calls',
        actions: [{ tool: 'apply_patch', path: 'src/multi.ts', block_id: 'BLOCK_1' }],
      },
      ext,
      raw,
    )
    expect(parsed.toolCalls).toHaveLength(1)
    expect(parsed.toolCalls[0].name).toBe('apply_patch')
    expect(parsed.toolCalls[0].arguments.Edits).toHaveLength(2)
  })

  it('synthesizes ask_user when intent is ask_user and returns finished when intent is finish', () => {
    const ext = extractResponseBlocks('Mau pakai SQLite atau JSON file?')
    const askParsed = hydrateDecodedEnvelope(
      {
        intent: 'ask_user',
        question: 'Mau pakai SQLite atau JSON file?',
        options: ['SQLite', 'JSON file'],
        actions: [],
      },
      ext,
      'Mau pakai SQLite atau JSON file?',
    )
    expect(askParsed.finished).toBe(false)
    expect(askParsed.toolCalls).toHaveLength(1)
    expect(askParsed.toolCalls[0].name).toBe('ask_user')
    expect(askParsed.toolCalls[0].arguments).toEqual({
      Question: 'Mau pakai SQLite atau JSON file?',
      Options: ['SQLite', 'JSON file'],
    })

    const finishParsed = hydrateDecodedEnvelope(
      {
        intent: 'finish',
        summary: 'Semua perubahan selesai dan lulus test.',
        actions: [],
      },
      extractResponseBlocks('Selesai.'),
      'Selesai.',
    )
    expect(finishParsed.finished).toBe(true)
    expect(finishParsed.toolCalls).toHaveLength(0)
    expect(finishParsed.cleanContent).toBe('Semua perubahan selesai dan lulus test.')
  })

  it('extracts loose natural Indonesian reply (no File: prefix) with batched install + write + run blocks', () => {
    const raw = `Untuk mengunduh audio dari playlist YouTube secara otomatis:

### 1. Persiapan Dependencies
\`\`\`bash
pip install yt-dlp

\`\`\`
* **Linux:** \`sudo apt update && sudo apt install ffmpeg\`

### 2. Skrip Python (\`download_playlist.py\`)
Simpan kode berikut ke dalam file bernama \`download_playlist.py\`:

\`\`\`python
import os
import yt_dlp

print("ok")
\`\`\`

### 3. Cara Menjalankan
\`\`\`bash
python download_playlist.py

\`\`\``

    const ext = extractResponseBlocks(raw)
    expect(ext.blockOrder).toEqual(['BLOCK_1', 'BLOCK_2', 'BLOCK_3'])
    expect(ext.blocks.get('BLOCK_1')?.content).toBe('pip install yt-dlp')
    expect(ext.blocks.get('BLOCK_2')?.content).toBe('import os\nimport yt_dlp\n\nprint("ok")')
    expect(ext.blocks.get('BLOCK_3')?.content).toBe('python download_playlist.py')

    const hydrated = hydrateDecodedEnvelope(
      {
        // Even if lfm3 sets intent="ask_user" while emitting actions, do not append a spurious ask_user
        intent: 'ask_user',
        summary: 'Install yt-dlp & ffmpeg, buat download_playlist.py, lalu jalankan skrip.',
        actions: [
          { tool: 'run_command', block_id: 'BLOCK_1', command: 'pip install yt-dlp' },
          // Reused block_id with a distinct inline command should keep the inline command
          { tool: 'run_command', block_id: 'BLOCK_1', command: 'sudo apt update && sudo apt install ffmpeg' },
          { tool: 'write_file', path: 'download_playlist.py', block_id: 'BLOCK_2' },
          { tool: 'run_command', block_id: 'BLOCK_3' },
        ],
      },
      ext,
      raw,
    )

    expect(hydrated.toolCalls).toHaveLength(4)
    expect(hydrated.toolCalls.map((c) => c.name)).toEqual([
      'run_command',
      'run_command',
      'write_file',
      'run_command',
    ])
    expect(hydrated.toolCalls[0].arguments.CommandLine).toBe('pip install yt-dlp')
    expect(hydrated.toolCalls[1].arguments.CommandLine).toBe('sudo apt update && sudo apt install ffmpeg')
    expect(hydrated.toolCalls[2].arguments.TargetFile).toBe('download_playlist.py')
    expect(hydrated.toolCalls[2].arguments.CodeContent).toBe('import os\nimport yt_dlp\n\nprint("ok")')
    expect(hydrated.toolCalls[3].arguments.CommandLine).toBe('python download_playlist.py')
  })

  it('detects STATUS: DONE and completion summaries with Usage placeholder blocks as finished', () => {
    const doneWithUsage = `STATUS: DONE
Created downloadPlaylist.py and verified syntax.

Usage:
\`\`\`bash
python3 downloadPlaylist.py "https://www.youtube.com/playlist?list=<REAL_ID>" [outdir]
\`\`\``
    expect(isExplicitFinishReply(doneWithUsage, extractResponseBlocks(doneWithUsage))).toBe(true)

    const recapReply = `Task complete. Deliverable: /data/arts/downloadsong/downloadPlaylist.py

\`\`\`python
print("done")
\`\`\`

Usage:
\`\`\`bash
python3 downloadPlaylist.py "https://www.youtube.com/playlist?list=<REAL_ID>" [outdir]
\`\`\``
    expect(isExplicitFinishReply(recapReply, extractResponseBlocks(recapReply))).toBe(true)

    const activeWorkReply = `File: downloadPlaylist.py
\`\`\`python
print("hi")
\`\`\`
\`\`\`bash
python3 -m py_compile downloadPlaylist.py
\`\`\``
    expect(isExplicitFinishReply(activeWorkReply, extractResponseBlocks(activeWorkReply))).toBe(false)
  })

  it('blocks hallucinated commands, placeholder paths, and code/bash block type mismatches', () => {
    const raw = `File: downloadPlaylist.py
\`\`\`python
#!/usr/bin/env python3
print("ok")
\`\`\`
\`\`\`bash
python3 -m py_compile downloadPlaylist.py
\`\`\``
    const ext = extractResponseBlocks(raw)

    // Path sanitizer checks
    expect(sanitizeDecodedPath('File: downloadPlaylist.py')).toBe('downloadPlaylist.py')
    expect(sanitizeDecodedPath('<to be determined from BLOCK_1>')).toBe('')
    expect(sanitizeDecodedPath('[BLOCK_1 (text, 21 lines)]')).toBe('')
    expect(sanitizeDecodedPath('BLOCK_2')).toBe('')
    expect(sanitizeDecodedPath('[FILE_PATH]')).toBe('')

    // Placeholder command checks
    expect(isPlaceholderOrUsageCommand('bash -c \'echo "Executing BLOCK_1"\'')).toBe(true)
    expect(isPlaceholderOrUsageCommand('python3 downloadPlaylist.py "https://www.youtube.com/playlist?list=<REAL_ID>" [outdir]')).toBe(true)
    expect(isPlaceholderOrUsageCommand('#!/usr/bin/env python3\nimport sys')).toBe(true)
    expect(isPlaceholderOrUsageCommand('python3 -m py_compile downloadPlaylist.py')).toBe(false)

    // Hydrator guards against all 44-turn trace hallucinations
    const hydrated = hydrateDecodedEnvelope(
      {
        intent: 'tool_calls',
        actions: [
          // Hallucinated placeholder path -> dropped
          { tool: 'write_file', path: '<to be determined from BLOCK_1>', block_id: 'BLOCK_1' },
          // Mismatched bash block written to .py -> dropped
          { tool: 'write_file', path: 'downloadPlaylist.py', block_id: 'BLOCK_2' },
          // Mismatched python block run as bash -> dropped
          { tool: 'run_command', block_id: 'BLOCK_1' },
          // Hallucinated command not present in rawResponse -> dropped
          { tool: 'run_command', command: 'chmod 755 script.sh' },
          // Valid write_file (with File: prefix stripped) + valid bash verification
          { tool: 'write_file', path: 'File: downloadPlaylist.py', block_id: 'BLOCK_1' },
          { tool: 'run_command', block_id: 'BLOCK_2' },
        ],
      },
      ext,
      raw,
    )

    expect(hydrated.toolCalls).toHaveLength(2)
    expect(hydrated.toolCalls[0].name).toBe('write_file')
    expect(hydrated.toolCalls[0].arguments.TargetFile).toBe('downloadPlaylist.py')
    expect(hydrated.toolCalls[0].arguments.CodeContent).toContain('print("ok")')
    expect(hydrated.toolCalls[1].name).toBe('run_command')
    expect(hydrated.toolCalls[1].arguments.CommandLine).toBe('python3 -m py_compile downloadPlaylist.py')
  })

  it('handles scraped web-chat DOM language lines above fences, empty-replacement hunks, and groups multi-hunk File: patches', () => {
    const scraped = `File: downloader.py

python

\`\`\`
<<<<<<< SEARCH
import argparse
import sys
=======
import argparse
import shutil
import sys
>>>>>>> REPLACE
\`\`\`

File: downloader.py

python

\`\`\`
<<<<<<< SEARCH
REMOVE_THIS_LINE
=======
>>>>>>> REPLACE
\`\`\`

bash

\`\`\`
python3 -m py_compile downloader.py && echo "compile OK"
\`\`\``

    const ext = extractResponseBlocks(scraped)
    expect(ext.blockOrder).toEqual(['BLOCK_1', 'BLOCK_2', 'BLOCK_3'])
    expect(ext.blocks.get('BLOCK_1')?.type).toBe('patch')
    expect(ext.blocks.get('BLOCK_2')?.type).toBe('patch')
    expect(ext.blocks.get('BLOCK_2')?.hunks).toEqual([
      { TargetContent: 'REMOVE_THIS_LINE', ReplacementContent: '' },
    ])
    expect(ext.blocks.get('BLOCK_3')?.type).toBe('bash')

    const calls = extractDeterministicFileAndBashCalls(ext)
    expect(calls).toHaveLength(2)
    expect(calls[0].name).toBe('apply_patch')
    expect(calls[0].arguments.TargetFile).toBe('downloader.py')
    expect(calls[0].arguments.Edits).toHaveLength(2)
    expect(calls[0].arguments.Edits[1]).toEqual({
      TargetContent: 'REMOVE_THIS_LINE',
      ReplacementContent: '',
    })
    expect(calls[1].name).toBe('run_command')
    expect(calls[1].arguments.CommandLine).toBe('python3 -m py_compile downloader.py && echo "compile OK"')
  })

  it('recognizes Indonesian completion summaries and blocks PLxxxxxxxx / URL / truncated OLAK5uy_... example commands', () => {
    const indoDone = `Semua verifikasi lolos — skrip siap dipakai.

Siap download — tinggal ganti URL-nya:
\`\`\`bash
cd /data/arts/downloadsong
python3 ytmusic-dl.py "https://music.youtube.com/playlist?list=PLxxxxxxxx"
python3 ytmusic-dl.py URL -f m4a -j 3
\`\`\`

Mau saya tambahkan fitur lain?`

    expect(isPlaceholderOrUsageCommand('python3 ytmusic-dl.py "https://music.youtube.com/playlist?list=PLxxxxxxxx"')).toBe(true)
    expect(isPlaceholderOrUsageCommand('python3 ytmusic-dl.py "https://music.youtube.com/playlist?list=OLAK5uy_kAbCdEfGh..."')).toBe(true)
    expect(isPlaceholderOrUsageCommand('python3 ytmusic-dl.py URL -f m4a -j 3')).toBe(true)
    expect(isExplicitFinishReply(indoDone, extractResponseBlocks(indoDone))).toBe(true)
  })

  it('rejects hallucinated annotated filenames and upgrades partial snippet overwrites into read_file + apply_patch', async () => {
    expect(sanitizeDecodedPath('/data/arts/downloadsong/player.html (script part?)')).toBe('')
    expect(sanitizeDecodedPath('player.html (optional)')).toBe('')
    expect(sanitizeDecodedPath('player.html?')).toBe('')
    expect(sanitizeDecodedPath('player.html')).toBe('player.html')

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-decoder-'))
    const playerPath = path.join(tmpDir, 'player.html')
    const existingHtml = [
      '<!DOCTYPE html>',
      '<html>',
      '<head><style>',
      '  button { background: none; color: var(--muted); }',
      '  button.active-toggle { color: var(--primary); }',
      '</style></head>',
      '<body>',
      '<header><h1><span>▶</span> Local Music</h1></header>',
      '<script>',
      'document.getElementById("shuffle-btn").onclick = () => {};',
      '</script>',
      '</body></html>',
    ].join('\n')
    fs.writeFileSync(playerPath, existingHtml, 'utf8')

    const cssSnippet = 'button.active-toggle { background: rgba(255, 0, 51, 0.22); }'
    const rawReply = 'Ganti bagian CSS `.active-toggle` di `player.html`:\n```css\n' + cssSnippet + '\n```'

    expect(isDestructivePartialOverwrite(playerPath, cssSnippet, existingHtml, rawReply)).toBe(true)
    expect(isDestructivePartialOverwrite(playerPath, existingHtml + '\n<!-- ok -->', existingHtml, rawReply)).toBe(false)

    try {
      const destructiveParsed = {
        cleanContent: '',
        finished: false,
        toolCalls: [
          {
            id: 'c1',
            name: 'write_file' as const,
            arguments: { TargetFile: 'player.html', CodeContent: cssSnippet, Overwrite: true },
          },
        ],
      }

      // Case 1: synthesizer returns 2 verified hunks -> [read_file, apply_patch]
      const upgraded = await upgradePartialOverwritesToPatches(destructiveParsed, rawReply, {
        workspaceRoot: tmpDir,
        patchSynthesizer: async () => [
          {
            TargetContent: '  button.active-toggle { color: var(--primary); }',
            ReplacementContent: '  button.active-toggle { background: rgba(255, 0, 51, 0.22); }',
          },
          {
            TargetContent: '<header><h1><span>▶</span> Local Music</h1></header>',
            ReplacementContent: '<header><h1><span>▶</span> Local Music <small id="mode-status"></small></h1></header>',
          },
        ],
      })

      expect(upgraded.toolCalls.map((c) => c.name)).toEqual(['read_file', 'apply_patch'])
      expect(upgraded.toolCalls[0].arguments.AbsolutePath).toBe(playerPath)
      expect(upgraded.toolCalls[1].arguments.TargetFile).toBe(playerPath)
      expect(upgraded.toolCalls[1].arguments.Edits).toHaveLength(2)

      // Case 2: synthesizer returns 0 hunks -> fail closed to [read_file] only (no destructive write_file)
      const failClosed = await upgradePartialOverwritesToPatches(destructiveParsed, rawReply, {
        workspaceRoot: tmpDir,
        patchSynthesizer: async () => [],
      })
      expect(failClosed.toolCalls.map((c) => c.name)).toEqual(['read_file'])
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('auto-detects unlabeled bash heredocs and HTML blocks and normalizes BLOCK1 -> BLOCK_1', () => {
    const rawHeredoc = `Salin dan jalankan perintah berikut:\n\`\`\`\ncat << 'EOF' > /data/arts/downloadsong/player.html\n<!DOCTYPE html>\n<html><body>ok</body></html>\nEOF\n\`\`\``
    const extBash = extractResponseBlocks(rawHeredoc)
    expect(extBash.blocks.get('BLOCK_1')?.type).toBe('bash')

    const hydratedBash = hydrateDecodedEnvelope(
      {
        intent: 'tool_calls',
        actions: [{ tool: 'run_command', block_id: 'BLOCK1' }],
      },
      extBash,
      rawHeredoc,
    )
    expect(hydratedBash.toolCalls).toHaveLength(1)
    expect(hydratedBash.toolCalls[0].name).toBe('run_command')
    expect(hydratedBash.toolCalls[0].arguments.CommandLine).toContain("cat << 'EOF'")

    const rawHtml = `Simpan ke player.html:\n\`\`\`\n<!DOCTYPE html>\n<html><body>hello</body></html>\n\`\`\``
    const extHtml = extractResponseBlocks(rawHtml)
    expect(extHtml.blocks.get('BLOCK_1')?.lang).toBe('html')
    expect(extHtml.skeleton).toContain('<!DOCTYPE html>')

    const hydratedHtml = hydrateDecodedEnvelope(
      {
        intent: 'tool_calls',
        actions: [{ tool: 'write_file', path: 'player.html', block_id: 'BLOCK1' }],
      },
      extHtml,
      rawHtml,
    )
    expect(hydratedHtml.toolCalls).toHaveLength(1)
    expect(hydratedHtml.toolCalls[0].name).toBe('write_file')
    expect(hydratedHtml.toolCalls[0].arguments.TargetFile).toBe('player.html')
  })

  it('detects LFM model names', () => {
    expect(isLfmModel('lfm3')).toBe(true)
    expect(isLfmModel('lfm3:1.7b')).toBe(true)
    expect(isLfmModel('qwen2.5')).toBe(false)
  })

  it('parses bold/heading File directives, fence metadata, and does not misinterpret player.py response as ask_user/finish', async () => {
    expect(extractExplicitFileDirective('File: player.py')).toBe('player.py')
    expect(extractExplicitFileDirective('**File: `player.py`**')).toBe('player.py')
    expect(extractExplicitFileDirective('**File:** `player.py`')).toBe('player.py')
    expect(extractExplicitFileDirective('### File: `player.py`')).toBe('player.py')
    expect(extractExplicitFileDirective('- **File: `src/app.ts`**')).toBe('src/app.ts')

    const playerReply = `# Media Player Sederhana untuk Lagu Terdownload

Karena workspace-mu sudah punya \`downloads/\`, saya buatkan app GUI **Tkinter + pygame**.

**File: \`player.py\`**

\`\`\`python
#!/usr/bin/env python3
import argparse
import tkinter as tk
from tkinter import ttk, messagebox
from pathlib import Path
import pygame

class PlayerApp:
    def __init__(self, root: tk.Tk, music_dir: Path):
        self.root = root
        self.music_dir = music_dir
        pygame.mixer.init()

    def run(self):
        self.root.mainloop()

def main():
    root = tk.Tk()
    app = PlayerApp(root, Path("downloads"))
    app.run()

if __name__ == "__main__":
    main()
\`\`\`

## Instalasi

\`\`\`bash
# wajib
pip install pygame
pip install mutagen
\`\`\`

## Cara pakai

\`\`\`bash
cd /home/faiq/data/arts/tst

# default: scan folder ./downloads
python3 player.py

# folder lain
python3 player.py -d /home/faiq/Music

# atur volume awal
python3 player.py --volume 0.4
\`\`\`

Mau saya tambahkan **mode shuffle**, **repeat**, **search/filter box**, atau **shutdown timer**?`

    const ext = extractResponseBlocks(playerReply)
    expect(isExplicitFinishReply(playerReply, ext)).toBe(false)

    const decoded = await decodeWithLocalLlm(playerReply, {
      userTask: 'buatkan app music media player di /home/faiq/data/arts/tst',
    })
    expect(decoded.ok).toBe(true)
    expect(decoded.durationMs).toBe(0)
    expect(decoded.parsed?.finished).toBe(false)
    expect(decoded.parsed?.toolCalls.map((c) => c.name)).toEqual(['write_file', 'run_command'])
    expect(decoded.parsed?.toolCalls[0].arguments.TargetFile).toBe('player.py')
    expect(decoded.parsed?.toolCalls[0].arguments.CodeContent).toContain('class PlayerApp:')
    expect(decoded.parsed?.toolCalls[1].arguments.CommandLine).toContain('pip install pygame')
    expect(decoded.parsed?.toolCalls[1].arguments.CommandLine).not.toContain('python3 player.py')
    expect(decoded.parsed?.toolCalls.some((c) => c.name === 'ask_user')).toBe(false)
  })

  it('supports fence info-string file paths, role-framed prompts, and loose fallback rescue', () => {
    const fenceRaw = `\`\`\`python:player.py
print("hello")
\`\`\``
    const fenceExt = extractResponseBlocks(fenceRaw)
    expect(fenceExt.blocks.get('BLOCK_1')?.filePath).toBe('player.py')
    const fenceCalls = extractDeterministicFileAndBashCalls(fenceExt)
    expect(fenceCalls).toHaveLength(1)
    expect(fenceCalls[0].name).toBe('write_file')
    expect(fenceCalls[0].arguments.TargetFile).toBe('player.py')
    expect(fenceCalls[0].arguments.CodeContent).toBe('print("hello")')

    const framed = buildDecoderUserPrompt('[BLOCK_1 (python, 10 lines: "import sys")]', 'buatkan script')
    expect(framed).toContain('=== ORIGINAL USER TASK ===')
    expect(framed).toContain('buatkan script')
    expect(framed).toContain('=== WEB CHAT ASSISTANT RESPONSE (IMPLEMENT THIS — NOT A MESSAGE FROM THE USER) ===')
    expect(framed).toContain('COMPLETE verbatim code')

    const looseRaw = `### 2. Skrip Python (\`download_playlist.py\`)
Simpan kode berikut ke dalam file bernama \`download_playlist.py\`:

\`\`\`python
print("ok")
\`\`\``
    const looseExt = extractResponseBlocks(looseRaw)
    const rescued = extractLooseFileBlocksFallback(looseExt)
    expect(rescued).toHaveLength(1)
    expect(rescued[0].name).toBe('write_file')
    expect(rescued[0].arguments.TargetFile).toBe('download_playlist.py')
    expect(rescued[0].arguments.CodeContent).toBe('print("ok")')
  })

  it('decodes multiple inline Run: commands deterministically in 0ms without dropping any', async () => {
    expect(extractInlineRunCommand('Run: ls -la src')).toBe('ls -la src')
    expect(extractInlineRunCommand('**Run:** `git status`')).toBe('git status')
    expect(extractInlineRunCommand('Run:')).toBe('')

    const raw = [
      'Saya perlu memeriksa file markdown dan implementasi chatbot.',
      '',
      'Run: find . -iname "*.md" | sort',
      '',
      'Run: grep -ril "chatbot" . --include="*.md"',
      '',
      'Run: `ls -la src/`',
      '',
      'Run: wc -l src/components/ChatbotSection.tsx',
    ].join('\n')

    const decoded = await decodeWithLocalLlm(raw, { userTask: 'validasi dokumentasi' })
    expect(decoded.ok).toBe(true)
    expect(decoded.durationMs).toBe(0)
    expect(decoded.parsed?.finished).toBe(false)
    expect(decoded.parsed?.toolCalls.map((c) => c.name)).toEqual([
      'run_command',
      'run_command',
      'run_command',
      'run_command',
    ])
    expect(decoded.parsed?.toolCalls.map((c) => c.arguments.CommandLine)).toEqual([
      'find . -iname "*.md" | sort',
      'grep -ril "chatbot" . --include="*.md"',
      'ls -la src/',
      'wc -l src/components/ChatbotSection.tsx',
    ])
  })

  it('preserves nested triple-backtick code blocks inside 4-backtick markdown files', async () => {
    const mdRaw = [
      'File: CHATBOT_WORKFLOW.md',
      '````markdown',
      '# Chatbot Workflow',
      '',
      '```json',
      '{ "status": "ok" }',
      '```',
      '',
      '```bash',
      'bun run sync:knowledge',
      '```',
      '````',
    ].join('\n')

    const decoded = await decodeWithLocalLlm(mdRaw, { userTask: 'update CHATBOT_WORKFLOW.md' })
    expect(decoded.ok).toBe(true)
    expect(decoded.durationMs).toBe(0)
    expect(decoded.parsed?.toolCalls).toHaveLength(1)
    expect(decoded.parsed?.toolCalls[0].name).toBe('write_file')
    expect(decoded.parsed?.toolCalls[0].arguments.TargetFile).toBe('CHATBOT_WORKFLOW.md')
    expect(decoded.parsed?.toolCalls[0].arguments.CodeContent).toContain('```json')
    expect(decoded.parsed?.toolCalls[0].arguments.CodeContent).toContain('bun run sync:knowledge')
  })

  it('labels command/file in formatNaturalToolResults and short-circuits follow-up deterministically in 0ms', async () => {
    const calls = [
      { id: 'c1', name: 'run_command' as const, arguments: { CommandLine: 'ls -la src' } },
      { id: 'c2', name: 'read_file' as const, arguments: { AbsolutePath: 'CHATBOT_WORKFLOW.md' } },
    ]
    const results = [
      { toolCallId: 'c1', name: 'run_command', output: 'App.tsx', isError: false, exitCode: 0 },
      { toolCallId: 'c2', name: 'read_file', output: '# Workflow', isError: false },
    ]

    const formatted = formatNaturalToolResults(results, calls)
    expect(formatted).toContain('Hasil jalankan command `ls -la src` (berhasil, exit 0):')
    expect(formatted).toContain('Isi file `CHATBOT_WORKFLOW.md`:')

    const decision = await decideFollowUpWithLocalLlm({
      userTask: 'cek file',
      webChatResponse: 'Run: ls -la src',
      executedCalls: calls,
      toolResults: results,
    })
    expect(decision.ok).toBe(true)
    expect(decision.durationMs).toBe(0)
    expect(decision.data?.decision).toBe('follow_up')
    expect(decision.data?.followUpPrompt).toContain('`ls -la src`')
    expect(decision.data?.followUpPrompt).toContain('`CHATBOT_WORKFLOW.md`')
  })

  it('parses unified diff blocks into patch hunks and classifies shebang bash scripts as code files', () => {
    const raw = [
      'Patch `src/auth.ts`:',
      '```diff',
      '--- a/src/auth.ts',
      '+++ b/src/auth.ts',
      '@@ -1,3 +1,4 @@',
      ' export function verifyToken(token: string) {',
      '+  if (!token.trim()) return false',
      '   return token.startsWith("Bearer ")',
      ' }',
      '```',
      '',
      'Save `scripts/deploy.sh`:',
      '```bash',
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'echo "Deploying..."',
      '```',
      '',
      'Check syntax:',
      '```bash',
      'bash -n scripts/deploy.sh',
      '```',
    ].join('\n')

    const parsedDiff = parseUnifiedDiffHunks(raw)
    expect(parsedDiff.filePath).toBe('src/auth.ts')
    expect(parsedDiff.hunks).toHaveLength(1)
    expect(parsedDiff.hunks[0].TargetContent).toContain('export function verifyToken')
    expect(parsedDiff.hunks[0].ReplacementContent).toContain('if (!token.trim()) return false')

    const ext = extractResponseBlocks(raw)
    expect(ext.blocks.get('BLOCK_1')?.type).toBe('patch')
    expect(ext.blocks.get('BLOCK_1')?.filePath).toBe('src/auth.ts')
    expect(ext.blocks.get('BLOCK_1')?.hunks).toHaveLength(1)
    expect(ext.blocks.get('BLOCK_2')?.type).toBe('code')
    expect(ext.blocks.get('BLOCK_2')?.content).toContain('#!/usr/bin/env bash')
    expect(ext.blocks.get('BLOCK_3')?.type).toBe('bash')
    expect(ext.blocks.get('BLOCK_3')?.content).toBe('bash -n scripts/deploy.sh')
  })

  it('decodes mixed write + delete + inline Run: via gated narrow decoders and skips doc-heading bash deterministically', async () => {
    const raw = [
      'Simpan ke `src/new-auth.ts`:',
      '```typescript',
      'export const ok = true',
      '```',
      '',
      'Hapus file lama `src/old-auth.ts`.',
      '',
      'Jalankan test:',
      '```bash',
      'npm test',
      '```',
      '',
      '## Cara menjalankan server',
      '```bash',
      'python3 src/engine.py --port 8080',
      '```',
      '',
      'Run: npm run typecheck',
    ].join('\n')

    const ext = extractResponseBlocks(raw)
    const capturedBashEnums: string[][] = []

    const mockStructuredChat = vi.fn(async (req: any) => {
      const props = req.schema?.properties ?? {}
      if (props.files) {
        return { ok: true, data: { files: [{ block_id: 'BLOCK_1', path: 'src/new-auth.ts' }] }, durationMs: 5 }
      }
      if (props.decisions) {
        capturedBashEnums.push(props.decisions.items.properties.block_id.enum)
        return { ok: true, data: { decisions: [{ block_id: 'BLOCK_2', action: 'execute_now' }] }, durationMs: 5 }
      }
      if (props.read_paths && props.delete_paths) {
        return {
          ok: true,
          data: { read_paths: [], delete_paths: ['src/old-auth.ts', 'src/new-auth.ts'] },
          durationMs: 5,
        }
      }
      return { ok: false, error: 'unexpected schema', durationMs: 1 }
    })

    const res = await decodeWithGatedNarrowDecoders(raw, ext, {
      userTask: 'ganti auth dan test',
      structuredChatFn: mockStructuredChat as any,
    })

    expect(res.ok).toBe(true)
    expect(res.parsed?.finished).toBe(false)
    // BLOCK_3 (under ## Cara menjalankan server) was deterministically excluded before Gate 2 LLM call
    expect(capturedBashEnums).toEqual([['BLOCK_2']])
    // src/new-auth.ts was written, src/old-auth.ts deleted (written path excluded from delete), npm test + inline Run executed
    expect(res.parsed?.toolCalls.map((c) => c.name)).toEqual([
      'write_file',
      'delete_file',
      'run_command',
      'run_command',
    ])
    expect(res.parsed?.toolCalls[0].arguments.TargetFile).toBe('src/new-auth.ts')
    expect(res.parsed?.toolCalls[1].arguments.TargetFile).toBe('src/old-auth.ts')
    expect(res.parsed?.toolCalls[2].arguments.CommandLine).toBe('npm test')
    expect(res.parsed?.toolCalls[3].arguments.CommandLine).toBe('npm run typecheck')
  })

  it('triggers conditional repair on invalid decoded paths and finishes cleanly for tutorial-only code blocks', async () => {
    const tutorialRaw = [
      '`async`/`await` adalah syntactic sugar di atas Promise:',
      '```javascript',
      'async function demo() { return 1 }',
      '```',
    ].join('\n')
    const ext = extractResponseBlocks(tutorialRaw)

    let fileCalls = 0
    const mockStructuredChat = vi.fn(async (req: any) => {
      if (req.schema?.properties?.files) {
        fileCalls++
        if (fileCalls === 1) {
          // Simulate a small-model hallucinating code text as a file path
          return { ok: true, data: { files: [{ block_id: 'BLOCK_1', path: 'async function demo() {' }] }, durationMs: 5 }
        }
        // Conditional repair fixes it to empty string (illustrative example)
        return { ok: true, data: { files: [{ block_id: 'BLOCK_1', path: '' }] }, durationMs: 5 }
      }
      return { ok: false, error: 'unexpected', durationMs: 1 }
    })

    const res = await decodeWithGatedNarrowDecoders(tutorialRaw, ext, {
      userTask: 'jelaskan async await',
      structuredChatFn: mockStructuredChat as any,
    })

    expect(fileCalls).toBe(2)
    expect(res.ok).toBe(true)
    expect(res.parsed?.finished).toBe(true)
    expect(res.parsed?.toolCalls).toEqual([])
  })

  it('keeps file-reading results verbatim past 6000 chars, summarizes non-file results >2000 chars, and applies water-filling at turn cap', async () => {
    const bigFileContent = 'const line = 1\n'.repeat(800) // ~12,000 chars (> 6,000)
    const bigTestLog = 'PASS tests/a.test.ts\n'.repeat(150) + 'FAIL tests/auth.test.ts:42 expected 200 got 401' // > 2,000 chars
    const smallGrep = 'src/auth.ts:10: verifyToken'

    const calls = [
      { id: 'c1', name: 'read_file' as const, arguments: { AbsolutePath: 'src/big.ts' } },
      { id: 'c2', name: 'run_command' as const, arguments: { CommandLine: 'sed -n "1,400p" CHATBOT_WORKFLOW.md' } },
      { id: 'c3', name: 'run_command' as const, arguments: { CommandLine: 'npm test' } },
      { id: 'c4', name: 'grep_search' as const, arguments: { Query: 'verifyToken' } },
    ]
    const results = [
      { toolCallId: 'c1', name: 'read_file', output: bigFileContent, isError: false },
      { toolCallId: 'c2', name: 'run_command', output: bigFileContent, isError: false, exitCode: 0 },
      { toolCallId: 'c3', name: 'run_command', output: bigTestLog, isError: true, exitCode: 1 },
      { toolCallId: 'c4', name: 'grep_search', output: smallGrep, isError: false },
    ]

    expect(isFileReadToolResult(results[0], calls[0])).toBe(true)
    expect(isFileReadToolResult(results[1], calls[1])).toBe(true)
    expect(isFileReadToolResult(results[2], calls[2])).toBe(false)
    expect(isFileReadToolResult(results[3], calls[3])).toBe(false)

    const mockSummarizer = vi.fn(async () => ({
      ok: true,
      data: { summary: 'FAIL tests/auth.test.ts:42 expected 200 got 401 (150 others passed)' },
      durationMs: 12,
    }))

    const prepared = await prepareNaturalToolResults(results, calls, {
      userTask: 'cek auth',
      structuredChatFn: mockSummarizer as any,
    })

    // Summarizer called ONLY once (for c3 npm test > 2000 chars), NEVER for read_file/sed or small grep
    expect(mockSummarizer).toHaveBeenCalledTimes(1)
    // Both 12k file reads stay 100% verbatim (total > 24k, well below 80k)
    expect(prepared.text.length).toBeGreaterThan(20_000)
    expect(prepared.text).toContain('[Ringkasan otomatis dari')
    expect(prepared.text).toContain('FAIL tests/auth.test.ts:42 expected 200 got 401')
    expect(prepared.text).toContain(smallGrep)

    // Water-filling check: when total exceeds maxTurnChars, small entries remain intact while large ones trim
    const capped = await prepareNaturalToolResults(results, calls, {
      userTask: 'cek auth',
      maxTurnChars: 3_000,
      structuredChatFn: mockSummarizer as any,
    })
    expect(capped.text.length).toBeLessThanOrEqual(3_100)
    expect(capped.text).toContain(smallGrep)
    expect(capped.text).toContain('FAIL tests/auth.test.ts:42')
    expect(capped.text).toContain('truncated')
  })

  it('executes standalone Run: bash blocks deterministically in 0ms without LLM classification', async () => {
    const raw = [
      'Jalankan deploy:',
      '',
      'Run:',
      '```bash',
      'cd services/chatbot-worker',
      'bun run deploy',
      '```',
      '',
      'Run:',
      '```bash',
      'curl -s https://example.com/health',
      '```',
    ].join('\n')

    const ext = extractResponseBlocks(raw)
    const mockChat = vi.fn()
    const res = await decodeWithGatedNarrowDecoders(raw, ext, {
      userTask: 'deploy dan cek health',
      structuredChatFn: mockChat as any,
    })

    expect(mockChat).not.toHaveBeenCalled()
    expect(res.ok).toBe(true)
    expect(res.parsed?.finished).toBe(false)
    expect(res.parsed?.toolCalls.map((c) => c.name)).toEqual(['run_command', 'run_command'])
    expect(res.parsed?.toolCalls[0].arguments.CommandLine).toContain('bun run deploy')
    expect(res.parsed?.toolCalls[1].arguments.CommandLine).toContain('/health')
  })

  it('rejects directory paths, bare language names, and metric tokens in isValidDecodedFilePath', () => {
    expect(isValidDecodedFilePath('services/chatbot-worker/src')).toBe('')
    expect(isValidDecodedFilePath('services/chatbot-worker/src/')).toBe('')
    expect(isValidDecodedFilePath('R@k')).toBe('')
    expect(isValidDecodedFilePath('MRR')).toBe('')
    expect(isValidDecodedFilePath('nDCG@6')).toBe('')
    expect(isValidDecodedFilePath('javascript')).toBe('')
    expect(isValidDecodedFilePath('services/chatbot-worker/src/index.ts')).toBe('services/chatbot-worker/src/index.ts')
    expect(isValidDecodedFilePath('.env.local')).toBe('.env.local')
    expect(isValidDecodedFilePath('Dockerfile')).toBe('Dockerfile')
    expect(isValidDecodedFilePath('Makefile')).toBe('Makefile')
  })

  it('scopes execution strictly to ## Actions and ignores quoted code/bash inside ## Report in 0ms', async () => {
    const raw = [
      '## Actions',
      'Read: services/chatbot-worker/src/gemini.ts',
      'Read: services/chatbot-worker/src/workersAI.ts',
      'Run:',
      '```bash',
      'wc -c services/chatbot-worker/src/knowledge.json',
      '```',
      '',
      '## Report',
      'Faktanya di `services/chatbot-worker/src/index.ts` baris 122-150:',
      '```ts',
      'const rerankMode = (c.env?.RERANK_MODE || "rrf").toLowerCase();',
      '...',
      'relevantChunks = rrfRerank(candidates, 6);',
      '```',
      'Contoh pemakaian:',
      '```bash',
      'npx wrangler deploy',
      '```',
    ].join('\n')

    const res = await decodeWithLocalLlm(raw, { userTask: 'audit dokumentasi chatbot' })
    expect(res.ok).toBe(true)
    expect(res.durationMs).toBe(0)
    expect(res.parsed?.finished).toBe(false)
    expect(res.parsed?.toolCalls.map((c) => c.name)).toEqual(['read_file', 'read_file', 'run_command'])
    expect(res.parsed?.toolCalls[0].arguments.AbsolutePath).toBe('services/chatbot-worker/src/gemini.ts')
    expect(res.parsed?.toolCalls[1].arguments.AbsolutePath).toBe('services/chatbot-worker/src/workersAI.ts')
    expect(res.parsed?.toolCalls[2].arguments.CommandLine).toBe('wc -c services/chatbot-worker/src/knowledge.json')
  })

  it('finishes in 0ms when ## Actions is None even if ## Report contains quoted code blocks', async () => {
    const raw = [
      '## Actions',
      'None',
      '',
      '## Report',
      'Faktanya di `services/chatbot-worker/src/index.ts`:',
      '```ts',
      'if (!result) {',
      '  result = await askWorkersAI(prompt, relevantChunks, c.env?.AI, deadlineMs);',
      '}',
      '```',
    ].join('\n')

    const res = await decodeWithLocalLlm(raw, { userTask: 'audit dokumentasi chatbot' })
    expect(res.ok).toBe(true)
    expect(res.durationMs).toBe(0)
    expect(res.parsed?.finished).toBe(true)
    expect(res.parsed?.toolCalls).toEqual([])
  })

  it('skips quoted audit excerpts (Faktanya / baris / ...) without ## Actions and routes blocked file requests to Gate 3', async () => {
    const raw = [
      '## Hasil audit',
      'Faktanya di `services/chatbot-worker/src/index.ts` baris 156-158:',
      '```ts',
      'if (!result) {',
      '  result = await askWorkersAI(prompt, relevantChunks, c.env?.AI, deadlineMs);',
      '}',
      '```',
      'Faktanya `index.ts` baris 122-150:',
      '```ts',
      'const rerankMode = (c.env?.RERANK_MODE || "rrf").toLowerCase();',
      '...',
      'relevantChunks = rrfRerank(candidates, 6);',
      '```',
      'Saya terblokir. Silakan kirim file berikut:',
      '- `services/chatbot-worker/src/gemini.ts`',
      '- `services/chatbot-worker/src/workersAI.ts`',
    ].join('\n')

    const ext = extractResponseBlocks(raw)
    const mockChat = vi.fn(async (req: any) => {
      const sys = String(req.messages?.[0]?.content || '')
      // Gate 1 must NOT be called because both code blocks are quoted excerpts
      expect(sys).not.toContain('file-path mapper')
      if (sys.includes('read_paths')) {
        return {
          ok: true,
          data: {
            read_paths: ['services/chatbot-worker/src/gemini.ts', 'services/chatbot-worker/src/workersAI.ts'],
            delete_paths: [],
          },
          durationMs: 5,
        }
      }
      if (sys.includes('"read_files"')) {
        return {
          ok: true,
          data: {
            intent: 'read_files',
            paths: ['services/chatbot-worker/src/gemini.ts', 'services/chatbot-worker/src/workersAI.ts'],
          },
          durationMs: 5,
        }
      }
      return { ok: true, data: {}, durationMs: 1 }
    })

    const res = await decodeWithGatedNarrowDecoders(raw, ext, {
      userTask: 'audit dokumentasi chatbot',
      structuredChatFn: mockChat as any,
    })

    expect(res.ok).toBe(true)
    expect(res.parsed?.finished).toBe(false)
    expect(res.parsed?.toolCalls.some((c) => c.name === 'write_file')).toBe(false)
    expect(res.parsed?.toolCalls.map((c) => c.arguments.AbsolutePath)).toEqual([
      'services/chatbot-worker/src/gemini.ts',
      'services/chatbot-worker/src/workersAI.ts',
    ])
  })

  it('keeps inner triple-backticks intact inside a 3-backtick SEARCH/REPLACE patch block', async () => {
    const raw = [
      '## Actions',
      '',
      'File: CHATBOT_SETUP.md',
      '```markdown',
      '<<<<<<< SEARCH',
      '         Last:     Static temporary-busy notice (model: "service-fallback")',
      '',
      '### 6.1 Endpoints',
      '=======',
      '         Last:     Static temporary-busy notice (model: "service-fallback")',
      '```',
      '',
      '### 6.1 Endpoints',
      '>>>>>>> REPLACE',
      '',
      '<<<<<<< SEARCH',
      '- **Prompt size:** prompts longer than `MAX_PROMPT_LENGTH` are rejected.',
      '```',
      '=======',
      '- **Prompt size:** prompts longer than `MAX_PROMPT_LENGTH` are rejected.',
      '>>>>>>> REPLACE',
      '```',
    ].join('\n')

    const res = await decodeWithLocalLlm(raw, { userTask: 'update CHATBOT_SETUP.md' })
    expect(res.ok).toBe(true)
    expect(res.durationMs).toBe(0)
    expect(res.parsed?.toolCalls).toHaveLength(1)
    expect(res.parsed?.toolCalls[0].name).toBe('apply_patch')
    expect(res.parsed?.toolCalls[0].arguments.TargetFile).toBe('CHATBOT_SETUP.md')
    expect(res.parsed?.toolCalls[0].arguments.Edits).toHaveLength(2)
    expect(res.parsed?.toolCalls[0].arguments.Edits[0].ReplacementContent).toContain('```')
    expect(res.parsed?.toolCalls[0].arguments.Edits[1].TargetContent).toContain('```')
  })

  it('salvages explicit Run: verification commands in ## Report while ignoring bare code/usage blocks', async () => {
    const raw = [
      '## Actions',
      '',
      'File: services/chatbot-worker/README.md',
      '````markdown',
      '<<<<<<< SEARCH',
      '- TypeSafe Jev guardrails',
      '=======',
      '- Gemini Decision 1 guardrails',
      '>>>>>>> REPLACE',
      '````',
      '',
      '## Report',
      '',
      'Quoted snippet (must be ignored):',
      '```bash',
      'echo "bare bash in report must NOT run"',
      '```',
      '',
      '### Verifikasi setelah apply',
      '',
      'Run:',
      '```bash',
      'grep -nE "TypeSafe" services/chatbot-worker/README.md || echo "clean"',
      '```',
      '',
      '## Usage',
      'Run:',
      '```bash',
      'echo "usage section must NOT run"',
      '```',
    ].join('\n')

    const res = await decodeWithLocalLlm(raw, { userTask: 'update README and verify' })
    expect(res.ok).toBe(true)
    expect(res.durationMs).toBe(0)
    expect(res.parsed?.toolCalls.map((c) => c.name)).toEqual([
      'replace_file_content',
      'run_command',
    ])
    expect(res.parsed?.toolCalls[1].arguments.CommandLine).toBe(
      'grep -nE "TypeSafe" services/chatbot-worker/README.md || echo "clean"',
    )
  })
})
