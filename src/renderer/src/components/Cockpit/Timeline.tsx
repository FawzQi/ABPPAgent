import React, { useEffect, useMemo, useRef, useState } from 'react'
import { User, Bot, Sparkles, CheckCircle2, CircleAlert, CircleDashed, Loader2 } from 'lucide-react'
import { useSessionStore } from '../../stores/session-store'
import { ThinkingCard } from './ThinkingCard'
import { ToolCard } from './ToolCard'
import { MarkdownContent } from './MarkdownContent'

export const Timeline: React.FC = () => {
  const { timeline, activeSession, agentActivityBySession } = useSessionStore()
  const scrollRef = useRef<HTMLDivElement>(null)
  const isRunning = activeSession?.status === 'running'
  const currentActivity = activeSession ? agentActivityBySession[activeSession.id] : undefined
  const [elapsedSec, setElapsedSec] = useState(0)

  // Deduplicate legacy persisted sessions where a `finish` tool card was emitted
  // right before an identical `isFinish: true` assistant card.
  const visibleTimeline = useMemo(() => {
    return timeline.filter((item, idx) => {
      if (item.role === 'tool' && item.toolCall?.name === 'finish') {
        const next = timeline[idx + 1]
        if (next && next.role === 'assistant' && next.isFinish) {
          const toolText = (item.toolCall.result?.output || item.toolCall.args?.summary || '').trim()
          const nextText = (next.content || '').trim()
          if (!toolText || toolText === nextText) return false
        }
      }
      return true
    })
  }, [timeline])

  useEffect(() => {
    if (!isRunning) {
      setElapsedSec(0)
      return
    }
    const baseTs = currentActivity?.updatedAt ?? Date.now()
    const update = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - baseTs) / 1000)))
    update()
    const timer = window.setInterval(update, 1000)
    return () => window.clearInterval(timer)
  }, [isRunning, currentActivity?.updatedAt])

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [visibleTimeline, isRunning, currentActivity?.phase, currentActivity?.detail])

  return (
    <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-4">
      {visibleTimeline.length === 0 && !isRunning ? (
        <div className="flex flex-col items-center justify-center h-full text-center max-w-md mx-auto text-slate-400">
          <div className="w-12 h-12 rounded-xl bg-sky-950/60 border border-sky-800/50 flex items-center justify-center text-sky-400 mb-3 shadow-lg">
            <Sparkles size={24} />
          </div>
          <h2 className="text-sm font-semibold text-slate-200 mb-1">ABPPAgent Ready</h2>
          <p className="text-xs text-slate-400 leading-relaxed mb-4">
            Powered by your web chat subscription with zero API costs. The agent executes terminal commands, reads
            and writes code, and solves engineering tasks directly in your workspace.
          </p>
          <div className="grid grid-cols-1 gap-2 w-full text-left">
            <div className="p-2.5 rounded bg-[#1e2127] border border-[#2c3038] text-xs text-slate-300">
              <span className="font-semibold text-slate-200">Prompt:</span> "Inspect why tests are failing and fix them"
            </div>
            <div className="p-2.5 rounded bg-[#1e2127] border border-[#2c3038] text-xs text-slate-300">
              <span className="font-semibold text-slate-200">Prompt:</span> "Review project structure and implement missing endpoints"
            </div>
          </div>
        </div>
      ) : (
        visibleTimeline.map((item) => {
          if (item.role === 'user') {
            return (
              <div key={item.id} className="flex gap-3 items-start justify-end">
                <div className="bg-[#1e2127] border border-[#2c3038] text-slate-100 rounded-lg px-3.5 py-2 text-xs max-w-2xl leading-relaxed shadow-xs">
                  {item.content}
                </div>
                <div className="w-7 h-7 rounded-full bg-sky-600/80 border border-sky-500/40 flex items-center justify-center text-white shrink-0 mt-0.5">
                  <User size={14} />
                </div>
              </div>
            )
          }

          if (item.role === 'tool') {
            return <ToolCard key={item.id} item={item} />
          }

          // Assistant message
          const isFinished = item.isFinish || item.toolCall?.name === 'finish'
          return (
            <div key={item.id} className="flex gap-3 items-start">
              <div
                className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 mt-0.5 transition-colors ${
                  isFinished
                    ? 'bg-emerald-950/80 border border-emerald-500/80 text-emerald-400'
                    : 'bg-[#1e2127] border border-[#2c3038] text-sky-400'
                }`}
              >
                {isFinished ? <CheckCircle2 size={15} /> : <Bot size={14} />}
              </div>

              <div className="flex-1 max-w-3xl space-y-1">
                {item.thinking && <ThinkingCard thinking={item.thinking} />}

                {item.content && (
                  <div
                    className={`rounded-xl px-4 py-3 select-text transition-all duration-200 ${
                      isFinished
                        ? 'border border-emerald-500/40 bg-emerald-950/20 text-emerald-100'
                        : 'bg-[#1e2127] border border-[#2c3038] text-[#e6e8eb]'
                    }`}
                  >
                    {isFinished && (
                      <div className="flex items-center gap-1.5 pb-2 mb-2.5 border-b border-emerald-500/20 text-emerald-400 font-semibold text-[11px] tracking-wide uppercase">
                        <CheckCircle2 size={13} className="text-emerald-400" />
                        <span>Task Finished</span>
                      </div>
                    )}
                    <MarkdownContent content={item.content} />
                    {item.verification && (
                      <div className={`mt-2 flex items-start gap-1.5 border-t pt-2 text-[11px] ${
                        item.verification.status === 'passed'
                          ? 'border-emerald-500/20 text-emerald-300'
                          : item.verification.status === 'failed'
                            ? 'border-rose-500/20 text-rose-300'
                            : 'border-slate-500/20 text-slate-400'
                      }`}>
                        {item.verification.status === 'passed' ? <CheckCircle2 size={13} /> : item.verification.status === 'failed' ? <CircleAlert size={13} /> : <CircleDashed size={13} />}
                        <span>{item.verification.summary}</span>
                      </div>
                    )}
                    {item.rawResponse && (
                      <details className="mt-2 border-t border-rose-500/20 pt-2 text-[11px] text-rose-200/80">
                        <summary className="cursor-pointer select-none">Raw provider response</summary>
                        <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap bg-[#0f1115] p-2 rounded border border-[#2c3038] text-slate-300 select-text">
                          {item.rawResponse}
                        </pre>
                      </details>
                    )}
                  </div>
                )}
              </div>
            </div>
          )
        })
      )}

      {isRunning && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center gap-2.5 px-3 py-2 rounded-lg bg-[#1a1d24] border border-sky-500/30 text-xs text-slate-200 max-w-3xl"
        >
          <Loader2 size={14} className="text-sky-400 animate-spin shrink-0" />
          <span className="font-medium text-sky-200">
            {currentActivity?.label || 'Working...'}
          </span>
          {currentActivity?.detail && (
            <span className="px-1.5 py-0.5 rounded bg-sky-950/60 border border-sky-800/50 text-[10px] font-mono text-sky-300 truncate max-w-[220px]">
              {currentActivity.detail}
            </span>
          )}
          <span className="ml-auto text-[10px] font-mono text-slate-400 tabular-nums shrink-0">
            {elapsedSec}s
          </span>
        </div>
      )}
    </div>
  )
}
