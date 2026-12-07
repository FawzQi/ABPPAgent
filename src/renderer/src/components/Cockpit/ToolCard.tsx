import React, { useState } from 'react'
import { Wrench, CheckCircle, XCircle, Clock, ChevronDown, ChevronRight, HelpCircle, AlertTriangle } from 'lucide-react'
import type { TimelineItem } from '@shared/types'
import { TerminalWidget } from './TerminalWidget'
import { InlineDiffCard } from './InlineDiffCard'
import { useSessionStore } from '../../stores/session-store'

interface ToolCardProps {
  item: TimelineItem
}

export const ToolCard: React.FC<ToolCardProps> = ({ item }) => {
  const { toolCall } = item
  const { approveTool, rejectTool, respondToUserInput } = useSessionStore()
  const [isOutputExpanded, setIsOutputExpanded] = useState(false)
  const [customInput, setCustomInput] = useState('')
  const [submittingAnswer, setSubmittingAnswer] = useState<string | null>(null)

  if (!toolCall) return null

  const { id, name, args, status, result, terminalStream, diff } = toolCall

  // 0. Finish Tool Call
  if (name === 'finish') {
    return (
      <div className="my-2 p-3 rounded-lg border border-emerald-500/40 bg-emerald-950/20 text-xs">
        <div className="flex items-center gap-1.5 pb-1.5 mb-2 border-b border-emerald-500/20 text-emerald-400 font-semibold text-[11px] tracking-wide uppercase">
          <CheckCircle size={13} className="text-emerald-400" />
          <span>Execution Complete</span>
        </div>
        {args?.thought && <p className="text-slate-300 italic mb-2">{args.thought}</p>}
        {result?.output && <div className="text-emerald-200 select-text whitespace-pre-wrap font-mono text-[11px]">{result.output}</div>}
      </div>
    )
  }

  // 1. Terminal Command
  if (name === 'run_command') {
    return (
      <div className="my-2">
        <TerminalWidget
          command={args.CommandLine || ''}
          output={terminalStream || result?.output}
          exitCode={result?.exitCode}
          isError={result?.isError}
          isRunning={status === 'auto_approved' && !result}
        />
        {status === 'pending' && (
          <div className="flex items-center justify-between px-3 py-2 bg-amber-950/20 border border-amber-900/30 rounded text-xs">
            <span className="text-amber-300 font-medium flex items-center gap-1.5">
              <AlertTriangle size={14} className="text-amber-400 shrink-0" />
              <span>Terminal command requires approval to run</span>
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => approveTool(id)}
                aria-label="Approve and execute terminal command"
                className="bg-emerald-600 hover:bg-emerald-500 text-white px-2.5 py-1 rounded font-medium transition cursor-pointer focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:outline-none"
              >
                Run Command
              </button>
              <button
                onClick={() => rejectTool(id)}
                aria-label="Reject terminal command"
                className="bg-rose-600/80 hover:bg-rose-500 text-white px-2.5 py-1 rounded font-medium transition cursor-pointer focus-visible:ring-2 focus-visible:ring-rose-400 focus-visible:outline-none"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    )
  }

  // 2. File Mutation (write_file / replace_file_content)
  if (name === 'write_file' || name === 'replace_file_content') {
    const filePath = args.TargetFile || args.AbsolutePath || 'file'
    return (
      <InlineDiffCard
        toolName={name}
        filePath={filePath}
        diff={diff}
        status={status}
        onApprove={() => approveTool(id)}
        onReject={() => rejectTool(id)}
      />
    )
  }

  // 3. User Input (ask_user)
  if (name === 'ask_user') {
    const question = args?.Question || args?.question || 'The agent requested your input:'
    const rawOptions = args?.Options || args?.options
    const options: string[] = Array.isArray(rawOptions)
      ? rawOptions.map((opt) => String(opt))
      : typeof rawOptions === 'string'
        ? rawOptions.split(/,\s*|\n/).map((s) => s.trim()).filter(Boolean)
        : []

    const finalAnswer = result?.output || submittingAnswer

    // Completed state feedback
    if (finalAnswer) {
      return (
        <div className="rounded border border-emerald-800/60 bg-emerald-950/20 p-3 my-2 text-xs transition-all duration-300">
          <div className="flex items-center justify-between gap-2 text-slate-300 font-medium mb-1.5">
            <div className="flex items-center gap-2 text-emerald-300 font-semibold">
              <CheckCircle size={15} className="text-emerald-400" />
              <span>{question}</span>
            </div>
            <span className="text-[11px] font-mono text-emerald-400 bg-emerald-950/80 border border-emerald-800/60 px-2 py-0.5 rounded flex items-center gap-1">
              ✓ Answered
            </span>
          </div>
          <div className="mt-2.5 pl-6 flex items-center gap-2">
            <span className="text-slate-400 text-xs">Response sent:</span>
            <span className="bg-emerald-900/50 border border-emerald-700/60 text-emerald-200 px-3 py-1 rounded font-medium shadow-sm">
              {finalAnswer}
            </span>
          </div>
        </div>
      )
    }

    const handleSelectOption = (opt: string) => {
      setSubmittingAnswer(opt)
      respondToUserInput(id, opt)
    }

    const handleCustomSubmit = () => {
      const trimmed = customInput.trim()
      if (!trimmed) return
      setSubmittingAnswer(trimmed)
      respondToUserInput(id, trimmed)
    }

    return (
      <div className="rounded border border-[#2c3038] bg-[#1e2127] p-3 my-2 text-xs transition-all">
        <div className="flex items-center gap-2 text-sky-300 font-semibold mb-2">
          <HelpCircle size={15} className="text-sky-400" />
          <span>{question}</span>
        </div>

        {options.length > 0 && (
          <div className="flex flex-wrap gap-2 mb-2">
            {options.map((opt, i) => (
              <button
                key={i}
                onClick={() => handleSelectOption(opt)}
                className="bg-sky-600 hover:bg-sky-500 text-white px-3 py-1 rounded transition cursor-pointer font-medium active:scale-95"
              >
                {opt}
              </button>
            ))}
          </div>
        )}

        <div className="flex items-center gap-2 mt-2">
          <input
            type="text"
            value={customInput}
            onChange={(e) => setCustomInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                handleCustomSubmit()
              }
            }}
            placeholder="Type your response..."
            className="flex-1 bg-[#16181d] border border-[#2c3038] rounded px-2.5 py-1 text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500"
          />
          <button
            onClick={handleCustomSubmit}
            disabled={!customInput.trim()}
            className="bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white px-3 py-1 rounded transition cursor-pointer font-medium active:scale-95"
          >
            Reply
          </button>
        </div>
      </div>
    )
  }

  // 4. Default inspection tool (read_file, list_directory)
  return (
    <div className="rounded border border-[#2c3038] bg-[#1e2127] my-2 overflow-hidden text-xs">
      <div
        role="button"
        tabIndex={0}
        aria-expanded={isOutputExpanded}
        aria-label={`Toggle output for tool ${name}`}
        onClick={() => setIsOutputExpanded(!isOutputExpanded)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setIsOutputExpanded(!isOutputExpanded)
          }
        }}
        className="flex items-center justify-between px-3 py-1.5 bg-[#16181d] hover:bg-[#20242c] cursor-pointer select-none border-b border-[#2c3038] focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:outline-none"
      >
        <div className="flex items-center gap-2 truncate">
          <Wrench size={13} className="text-slate-400 shrink-0" />
          <span className="font-semibold text-slate-200">{name}</span>
          <span className="text-slate-400 font-mono truncate">
            {args.AbsolutePath || args.DirectoryPath || JSON.stringify(args)}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {result ? (
            result.isError ? (
              <span className="text-rose-400 flex items-center gap-1 text-[11px]">
                <XCircle size={12} /> Failed
              </span>
            ) : (
              <span className="text-emerald-400 flex items-center gap-1 text-[11px]">
                <CheckCircle size={12} /> Completed
              </span>
            )
          ) : (
            <span className="text-sky-400 flex items-center gap-1 text-[11px]">
              <Clock size={12} className="animate-spin" /> In Progress
            </span>
          )}
          {isOutputExpanded ? <ChevronDown size={14} className="text-slate-400" /> : <ChevronRight size={14} className="text-slate-400" />}
        </div>
      </div>

      {isOutputExpanded && result && (
        <div className="p-3 bg-[#16181d] text-slate-300 font-mono text-[11px] whitespace-pre-wrap max-h-60 overflow-y-auto select-text leading-relaxed">
          {result.output}
        </div>
      )}
    </div>
  )
}
