import path from 'node:path'
import fs from 'node:fs'
import { getStorageDir } from '../db/database'
import type { PromptKey, PromptItemInfo, AllPromptsInfo, BasePromptInfo } from '../../../shared/types'

export const SIMPLE_OUTPUT_FORMAT_HINT = [
  'When proposing code changes:',
  '- Put plain `File: <path>` (no bold/markdown) on the line directly above each code block.',
  '- To edit an existing file, use `<<<<<<< SEARCH` / `=======` / `>>>>>>> REPLACE` with exact original lines (no `// ... rest of code ...` placeholders).',
  '- For a new file, output the complete file content without `...` placeholders.',
  '- When outputting a Markdown (`.md`) file that contains inner triple-backtick code blocks, wrap the outer file in 4 backticks (````markdown ... ````) so inner fences stay intact.',
  '- Put `Run:` directly above any shell command that must be executed now (e.g. install dependencies, syntax/test checks). Put usage examples or interactive/GUI launch commands under `## Usage` or `## Cara pakai` so they are not auto-executed.',
  '- If you need to inspect other files or search the workspace before editing, just list the file paths to read (or provide a bash search command) and I will return their contents.',
  '- Do not end with optional follow-up offers (e.g. "Would you like me to add X?" / "Mau saya tambahkan fitur lain?") — only ask a question if you are genuinely blocked and cannot produce the solution yet.',
].join('\n')

export const DEFAULT_BASE_PROMPT_TEMPLATE = `Workspace: {{workspacePath}}

{{projectContext}}

${SIMPLE_OUTPUT_FORMAT_HINT}`

export const DEFAULT_PER_TURN_SUFFIX_TEMPLATE = ''

export const DEFAULT_RECOVERY_PROMPT_TEMPLATE = `{{details}}`

export const DEFAULT_PROMPT_TEMPLATES: Record<PromptKey, string> = {
  basePrompt: DEFAULT_BASE_PROMPT_TEMPLATE,
  perTurnSuffix: DEFAULT_PER_TURN_SUFFIX_TEMPLATE,
  recoveryPrompt: DEFAULT_RECOVERY_PROMPT_TEMPLATE,
}

function getPromptsFilePath(): string {
  return path.join(getStorageDir(), 'custom-prompts.json')
}

function getLegacyPromptFilePath(): string {
  return path.join(getStorageDir(), 'base-prompt.txt')
}

function readStoredPrompts(): Partial<Record<PromptKey, string>> {
  try {
    const jsonFile = getPromptsFilePath()
    if (fs.existsSync(jsonFile)) {
      const raw = fs.readFileSync(jsonFile, 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') {
        return parsed
      }
    }
  } catch {
    // fallback below
  }

  // Backward compatibility migration from legacy base-prompt.txt
  try {
    const legacyFile = getLegacyPromptFilePath()
    if (fs.existsSync(legacyFile)) {
      const content = fs.readFileSync(legacyFile, 'utf8')
      if (content && content.trim().length > 0) {
        return { basePrompt: content }
      }
    }
  } catch {
    // ignore
  }

  return {}
}

function writeStoredPrompts(stored: Partial<Record<PromptKey, string>>): void {
  const file = getPromptsFilePath()
  const dir = path.dirname(file)
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }

  const tmp = `${file}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(stored, null, 2), 'utf8')
  fs.renameSync(tmp, file)
}

export function getAllPrompts(): AllPromptsInfo {
  const stored = readStoredPrompts()

  const buildItem = (key: PromptKey): PromptItemInfo => {
    const defaultTemplate = DEFAULT_PROMPT_TEMPLATES[key]
    const customValue = stored[key]
    const hasCustom = Boolean(customValue && customValue.trim().length > 0 && customValue !== defaultTemplate)

    return {
      current: hasCustom && customValue ? customValue : defaultTemplate,
      defaultPrompt: defaultTemplate,
      isCustom: hasCustom,
    }
  }

  return {
    basePrompt: buildItem('basePrompt'),
    perTurnSuffix: buildItem('perTurnSuffix'),
    recoveryPrompt: buildItem('recoveryPrompt'),
  }
}

export function getPrompt(key: PromptKey): PromptItemInfo {
  return getAllPrompts()[key]
}

export function savePrompt(key: PromptKey, prompt: string): AllPromptsInfo {
  const stored = readStoredPrompts()
  const defaultTemplate = DEFAULT_PROMPT_TEMPLATES[key]

  if (prompt && prompt.trim().length > 0 && prompt.trim() !== defaultTemplate.trim()) {
    stored[key] = prompt
  } else {
    delete stored[key]
  }

  writeStoredPrompts(stored)

  // If basePrompt was saved, also keep base-prompt.txt in sync for legacy readers
  if (key === 'basePrompt') {
    try {
      const legacyFile = getLegacyPromptFilePath()
      if (stored.basePrompt) {
        fs.writeFileSync(legacyFile, stored.basePrompt, 'utf8')
      } else if (fs.existsSync(legacyFile)) {
        fs.unlinkSync(legacyFile)
      }
    } catch {
      // ignore legacy file write failure
    }
  }

  return getAllPrompts()
}

export function resetPrompt(key: PromptKey): AllPromptsInfo {
  const stored = readStoredPrompts()
  delete stored[key]
  writeStoredPrompts(stored)

  if (key === 'basePrompt') {
    try {
      const legacyFile = getLegacyPromptFilePath()
      if (fs.existsSync(legacyFile)) {
        fs.unlinkSync(legacyFile)
      }
    } catch {
      // ignore
    }
  }

  return getAllPrompts()
}

export function resetAllPrompts(): AllPromptsInfo {
  try {
    const jsonFile = getPromptsFilePath()
    if (fs.existsSync(jsonFile)) {
      fs.unlinkSync(jsonFile)
    }
  } catch {
    // ignore
  }

  try {
    const legacyFile = getLegacyPromptFilePath()
    if (fs.existsSync(legacyFile)) {
      fs.unlinkSync(legacyFile)
    }
  } catch {
    // ignore
  }

  return getAllPrompts()
}

// Backward compatibility functions
export function getBasePrompt(): BasePromptInfo {
  return getPrompt('basePrompt')
}

export function saveBasePrompt(prompt: string): BasePromptInfo {
  const all = savePrompt('basePrompt', prompt)
  return all.basePrompt
}

export function resetBasePrompt(): string {
  resetPrompt('basePrompt')
  return DEFAULT_BASE_PROMPT_TEMPLATE
}
