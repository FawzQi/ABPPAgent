import React, { useState } from 'react'
import { Check, Copy } from 'lucide-react'

interface MarkdownContentProps {
  content: string
}

const LANG_LABELS: Record<string, string> = {
  sh: 'Bash',
  bash: 'Bash',
  shell: 'Shell',
  zsh: 'Zsh',
  py: 'Python',
  python: 'Python',
  ts: 'TypeScript',
  typescript: 'TypeScript',
  tsx: 'TSX',
  js: 'JavaScript',
  javascript: 'JavaScript',
  jsx: 'JSX',
  json: 'JSON',
  yaml: 'YAML',
  yml: 'YAML',
  html: 'HTML',
  css: 'CSS',
  sql: 'SQL',
  md: 'Markdown',
  markdown: 'Markdown',
  diff: 'Diff',
  text: 'Text',
}

const CODE_KEYWORDS = new Set([
  'import', 'from', 'as', 'def', 'class', 'return', 'if', 'elif', 'else', 'for', 'while', 'in',
  'try', 'except', 'finally', 'with', 'raise', 'pass', 'break', 'continue', 'and', 'or', 'not',
  'True', 'False', 'None', 'async', 'await', 'const', 'let', 'var', 'function', 'export', 'default',
  'interface', 'type', 'new', 'throw', 'catch', 'switch', 'case', 'true', 'false', 'null', 'undefined',
  'sudo', 'apt', 'pip', 'pip3', 'python', 'python3', 'npm', 'npx', 'git', 'cd', 'mkdir', 'chmod', 'echo',
])

function highlightCodeLine(line: string, lang: string): React.ReactNode {
  const isCommentLine =
    (lang === 'python' || lang === 'py' || lang === 'bash' || lang === 'sh' || lang === 'shell' || lang === 'yaml' || lang === 'yml')
      ? /^\s*#/.test(line)
      : /^\s*\/\//.test(line)

  if (isCommentLine) {
    return <span className="text-slate-500 italic">{line}</span>
  }

  // Tokenize strings, inline comments, numbers, and words
  const tokenRe = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|#.*$|\/\/.*$|\b[A-Za-z_][A-Za-z0-9_]*\b|\b\d+(?:\.\d+)?\b)/g
  const parts: React.ReactNode[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null
  let key = 0

  while ((match = tokenRe.exec(line)) !== null) {
    if (match.index > lastIndex) {
      parts.push(line.slice(lastIndex, match.index))
    }
    const tok = match[0]
    if (tok.startsWith('#') || tok.startsWith('//')) {
      parts.push(<span key={key++} className="text-slate-500 italic">{tok}</span>)
    } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith('`')) {
      parts.push(<span key={key++} className="text-emerald-300">{tok}</span>)
    } else if (/^\d/.test(tok)) {
      parts.push(<span key={key++} className="text-amber-300">{tok}</span>)
    } else if (CODE_KEYWORDS.has(tok)) {
      parts.push(<span key={key++} className="text-violet-400 font-medium">{tok}</span>)
    } else {
      parts.push(tok)
    }
    lastIndex = tokenRe.lastIndex
  }

  if (lastIndex < line.length) {
    parts.push(line.slice(lastIndex))
  }
  return parts.length > 0 ? parts : line
}

const CodeBlockCard: React.FC<{ lang: string; code: string }> = ({ lang, code }) => {
  const [copied, setCopied] = useState(false)
  const normalizedLang = (lang || '').trim().toLowerCase()
  const label = LANG_LABELS[normalizedLang] || (normalizedLang ? normalizedLang : 'Code')

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    })
  }

  const lines = code.split('\n')

  return (
    <div className="my-2.5 rounded-xl border border-[#2c3038] bg-[#121418] overflow-hidden">
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-[#22262e] bg-[#161920]">
        <span className="text-[11px] font-medium text-slate-300 select-none">{label}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-100 transition-colors cursor-pointer"
          title="Copy code"
        >
          {copied ? (
            <>
              <Check size={13} className="text-emerald-400" />
              <span className="text-emerald-400">Copied</span>
            </>
          ) : (
            <Copy size={13} />
          )}
        </button>
      </div>
      <pre className="p-3.5 overflow-x-auto text-[12px] leading-relaxed font-mono text-slate-200 select-text">
        <code>
          {lines.map((line, idx) => (
            <React.Fragment key={idx}>
              {highlightCodeLine(line, normalizedLang)}
              {idx < lines.length - 1 ? '\n' : ''}
            </React.Fragment>
          ))}
        </code>
      </pre>
    </div>
  )
}

function renderInline(text: string): React.ReactNode[] {
  const inlineRe =
    /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|\*[^*\n]+\*|_[^_\n]+_|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))/g
  const nodes: React.ReactNode[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null
  let key = 0

  while ((match = inlineRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index))
    }
    const token = match[0]
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key++}
          className="px-1.5 py-0.5 mx-0.5 rounded-md bg-[#262a33] border border-[#343946] font-mono text-[11px] text-slate-100"
        >
          {token.slice(1, -1)}
        </code>,
      )
    } else if (
      (token.startsWith('**') && token.endsWith('**')) ||
      (token.startsWith('__') && token.endsWith('__'))
    ) {
      nodes.push(
        <strong key={key++} className="font-semibold text-slate-50">
          {renderInline(token.slice(2, -2))}
        </strong>,
      )
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      nodes.push(
        <del key={key++} className="line-through text-slate-400">
          {renderInline(token.slice(2, -2))}
        </del>,
      )
    } else if (
      (token.startsWith('*') && token.endsWith('*')) ||
      (token.startsWith('_') && token.endsWith('_'))
    ) {
      nodes.push(
        <em key={key++} className="italic text-slate-200">
          {renderInline(token.slice(1, -1))}
        </em>,
      )
    } else if (token.startsWith('[') && match[2] && match[3]) {
      nodes.push(
        <a
          key={key++}
          href={match[3]}
          target="_blank"
          rel="noreferrer"
          className="text-sky-400 hover:text-sky-300 underline underline-offset-2"
        >
          {match[2]}
        </a>,
      )
    } else {
      nodes.push(token)
    }
    lastIndex = inlineRe.lastIndex
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex))
  }
  return nodes
}

type Block =
  | { type: 'code'; lang: string; code: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'hr' }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'paragraph'; text: string }

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim())
}

function parseMarkdownBlocks(raw: string): Block[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  const blocks: Block[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    // Skip blank lines
    if (!line.trim()) {
      i++
      continue
    }

    // Fenced code block
    const fenceMatch = line.match(/^\s*```([a-zA-Z0-9_+-]*)\s*$/)
    if (fenceMatch) {
      const lang = fenceMatch[1] || ''
      const codeLines: string[] = []
      i++
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++ // consume closing ```
      blocks.push({ type: 'code', lang, code: codeLines.join('\n').replace(/\n+$/, '') })
      continue
    }

    // Horizontal rule
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      blocks.push({ type: 'hr' })
      i++
      continue
    }

    // Heading (# to ####)
    const headingMatch = line.match(/^\s*(#{1,4})\s+(.+?)\s*$/)
    if (headingMatch) {
      blocks.push({ type: 'heading', level: headingMatch[1].length, text: headingMatch[2] })
      i++
      continue
    }

    // GFM Table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i + 1])
    ) {
      const headers = parseTableRow(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(parseTableRow(lines[i]))
        i++
      }
      blocks.push({ type: 'table', headers, rows })
      continue
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''))
        i++
      }
      blocks.push({ type: 'blockquote', lines: quoteLines })
      continue
    }

    // Unordered list
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, ''))
        i++
      }
      blocks.push({ type: 'ul', items })
      continue
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ''))
        i++
      }
      blocks.push({ type: 'ol', items })
      continue
    }

    // Paragraph (collect consecutive plain lines)
    const paraLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*```/.test(lines[i]) &&
      !/^\s*#{1,4}\s+/.test(lines[i]) &&
      !/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i])
      i++
    }
    blocks.push({ type: 'paragraph', text: paraLines.join('\n') })
  }

  return blocks
}

export const MarkdownContent: React.FC<MarkdownContentProps> = ({ content }) => {
  const blocks = parseMarkdownBlocks(content)

  return (
    <div className="space-y-2.5 text-[13px] leading-relaxed text-[#e6e8eb]">
      {blocks.map((block, idx) => {
        switch (block.type) {
          case 'code':
            return <CodeBlockCard key={idx} lang={block.lang} code={block.code} />

          case 'heading': {
            const cls =
              block.level === 1
                ? 'text-base font-semibold text-slate-50 pt-1'
                : block.level === 2
                  ? 'text-[14px] font-semibold text-slate-100 pt-1'
                  : 'text-[13px] font-semibold text-slate-100 pt-0.5'
            return (
              <div key={idx} className={cls}>
                {renderInline(block.text)}
              </div>
            )
          }

          case 'hr':
            return <hr key={idx} className="border-t border-[#2c3038] my-2" />

          case 'blockquote':
            return (
              <blockquote
                key={idx}
                className="border-l-2 border-sky-500/50 pl-3 py-0.5 text-slate-300 bg-sky-950/15 rounded-r"
              >
                {block.lines.map((l, li) => (
                  <p key={li}>{renderInline(l)}</p>
                ))}
              </blockquote>
            )

          case 'ul':
            return (
              <ul key={idx} className="list-disc pl-5 space-y-1 text-slate-200">
                {block.items.map((item, ii) => (
                  <li key={ii}>{renderInline(item)}</li>
                ))}
              </ul>
            )

          case 'ol':
            return (
              <ol key={idx} className="list-decimal pl-5 space-y-1 text-slate-200">
                {block.items.map((item, ii) => (
                  <li key={ii}>{renderInline(item)}</li>
                ))}
              </ol>
            )

          case 'table':
            return (
              <div key={idx} className="overflow-x-auto my-2 rounded-lg border border-[#2c3038]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-[#161920] text-slate-200 border-b border-[#2c3038]">
                    <tr>
                      {block.headers.map((h, hi) => (
                        <th key={hi} className="px-3 py-1.5 font-semibold">
                          {renderInline(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#22262e]">
                    {block.rows.map((row, ri) => (
                      <tr key={ri} className="bg-[#121418]/60">
                        {row.map((cell, ci) => (
                          <td key={ci} className="px-3 py-1.5 text-slate-300">
                            {renderInline(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )

          case 'paragraph':
            return (
              <p key={idx} className="whitespace-pre-line">
                {renderInline(block.text)}
              </p>
            )
        }
      })}
    </div>
  )
}
