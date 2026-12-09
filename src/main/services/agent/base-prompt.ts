import path from 'node:path'
import fs from 'node:fs'
import { getStorageDir } from '../db/database'
import type { PromptKey, PromptItemInfo, AllPromptsInfo, BasePromptInfo } from '../../../shared/types'

export const SIMPLE_OUTPUT_FORMAT_HINT = [
  'Structure your response into TWO sections whenever workspace actions are needed:',
  '1) `## Actions` — ONLY executable workspace actions to run right now (or `None` if no actions are needed):',
  '   - To read/inspect files: list the file paths to read using `Read: <path>` (one per line).',
  '   - To delete a file: write `Delete: <path>`.',
  '   - To write/edit a file: put plain `File: <path>` (no bold/markdown) directly above the code block. For existing files, use `<<<<<<< SEARCH` / `=======` / `>>>>>>> REPLACE` with exact original lines (no `...` placeholders). For new files, output complete file content. Wrap `.md` files containing inner triple-backtick blocks in 4 backticks (````markdown ... ````).',
  '   - To execute a shell command now (install, build, test, grep, or post-edit verification): put `Run:` directly above the bash block or `Run: <command>` INSIDE `## Actions` (never inside `## Report`).',
  '2) `## Report` — All explanations, audit findings, quoted code excerpts, or `## Usage` examples. Do NOT place `File:`, `Read:`, `Delete:`, or `Run:` directives inside `## Report` — code blocks there are read-only documentation and will NOT be written to disk or executed.',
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
