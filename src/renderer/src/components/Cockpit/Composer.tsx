import React, { useState, useRef, useEffect } from 'react'
import { Send, Square, Sparkles, FolderOpen, BookOpen, RotateCcw, ScrollText, Undo2, MessageSquare } from 'lucide-react'
import { useSessionStore } from '../../stores/session-store'
import { useToolsStore } from '../../stores/tools-store'
import type { AgentSkill } from '@shared/types'

export const Composer: React.FC = () => {
  const [text, setText] = useState('')
  const [suggestEnabled, setSuggestEnabled] = useState(true)
  const [alwaysAskWebChat, setAlwaysAskWebChat] = useState(false)
  const [selectedSkillIndex, setSelectedSkillIndex] = useState(0)
  const [isSlashDismissed, setIsSlashDismissed] = useState(false)
  const [showTrace, setShowTrace] = useState(false)
  const [trace, setTrace] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const {
    activeSession,
    workspacePath,
    setWorkspacePath,
    sendUserMessage,
    abortAgent,
    retryLastTurn,
    rollbackLastTurn,
    getRunLog,
  } = useSessionStore()
  const { openModal, skills, loadSkills } = useToolsStore()

  const isRunning = activeSession?.status === 'running'
  const isPaused = activeSession?.status === 'paused'

  const handleSelectFolder = async () => {
    if (!window.agentApi) return
    const folder = await window.agentApi.selectWorkspaceFolder()
    if (folder) {
      setWorkspacePath(folder)
      if (activeSession) {
        await window.agentApi.updateSessionSettings(activeSession.id, { workspacePath: folder })
      }
    }
  }

  // Fetch file suggestion & coordinator settings
  useEffect(() => {
    if (window.agentApi?.getFileSuggestionSettings) {
      window.agentApi
        .getFileSuggestionSettings()
        .then((s) => {
          if (s) {
            setSuggestEnabled(s.enabled ?? true)
            setAlwaysAskWebChat(s.alwaysAskWebChat ?? false)
          }
        })
        .catch(() => {})
    }
  }, [])

  // Fetch skills catalog
  useEffect(() => {
    loadSkills(workspacePath).catch(() => {})
  }, [workspacePath, activeSession?.id])

  const handleToggleSuggest = async () => {
    if (!window.agentApi?.saveFileSuggestionSettings) return
    const next = !suggestEnabled
    setSuggestEnabled(next)
    try {
      await window.agentApi.saveFileSuggestionSettings({ enabled: next })
    } catch {
      setSuggestEnabled(!next)
    }
  }

  const handleToggleAlwaysWebChat = async () => {
    if (!window.agentApi?.saveFileSuggestionSettings) return
    const next = !alwaysAskWebChat
    setAlwaysAskWebChat(next)
    try {
      await window.agentApi.saveFileSuggestionSettings({ alwaysAskWebChat: next })
    } catch {
      setAlwaysAskWebChat(!next)
    }
  }

  // Slash command autocomplete matching
  const isSlashActive = !isSlashDismissed && text.startsWith('/') && !text.includes(' ') && !text.includes('\n')
  const slashQuery = isSlashActive ? text.slice(1).toLowerCase() : ''
  const matchingSkills = isSlashActive
    ? skills.filter((s) => s.enabled && (!slashQuery || s.name.toLowerCase().includes(slashQuery))).slice(0, 8)
    : []

  useEffect(() => {
    setSelectedSkillIndex(0)
  }, [slashQuery])

  const handleSelectSkill = (skillName: string) => {
    setText(`/${skillName} `)
    setIsSlashDismissed(false)
    if (textareaRef.current) {
      textareaRef.current.focus()
    }
  }

  const handleSubmit = async () => {
    if (!text.trim()) return
    const msg = text.trim()
    setText('')
    setIsSlashDismissed(false)
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto'
    }
    // While a run is active the message is queued behind it rather than dropped.
    await sendUserMessage(msg, isRunning ? { queue: true } : undefined)
  }

  const toggleTrace = async () => {
    if (showTrace) {
      setShowTrace(false)
      return
    }
    setTrace(await getRunLog())
    setShowTrace(true)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (matchingSkills.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSelectedSkillIndex((prev) => (prev + 1) % matchingSkills.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSelectedSkillIndex((prev) => (prev - 1 + matchingSkills.length) % matchingSkills.length)
        return
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault()
        handleSelectSkill(matchingSkills[selectedSkillIndex].name)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setIsSlashDismissed(true)
        return
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSubmit()
    }
  }

  const handleInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value
    setText(val)
    if (!val.startsWith('/')) {
      setIsSlashDismissed(false)
    }
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto'
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 180)}px`
    }
  }

  return (
    <div className="relative border-t border-[#2c3038] bg-[#16181d] p-3">
      {/* Slash Command Autocomplete Popover */}
      {matchingSkills.length > 0 && (
        <div
          role="listbox"
          aria-label="Available agent skills"
          className="absolute bottom-full mb-1.5 left-3 right-3 sm:right-auto w-full max-w-[480px] bg-[#1a1d24] border border-[#2c3038] rounded-lg shadow-2xl z-40 overflow-hidden divide-y divide-[#252830] animate-in fade-in slide-in-from-bottom-2 duration-100"
        >
          <div className="px-3 py-1.5 bg-[#14161b] flex items-center justify-between text-[11px] text-slate-400">
            <span className="font-semibold text-slate-300 flex items-center gap-1.5">
              <BookOpen size={12} className="text-sky-400" />
              Agent Skills ({matchingSkills.length})
            </span>
            <span className="text-[10px] text-slate-400">
              ↑↓ navigate • Tab/Enter select • Esc dismiss
            </span>
          </div>
          <div className="max-h-56 overflow-y-auto">
            {matchingSkills.map((skill, idx) => {
              const isSelected = idx === selectedSkillIndex
              return (
                <div
                  key={skill.id}
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => handleSelectSkill(skill.name)}
                  onMouseEnter={() => setSelectedSkillIndex(idx)}
                  className={`px-3 py-2 cursor-pointer transition flex items-start gap-2.5 ${
                    isSelected ? 'bg-sky-950/50 text-slate-100' : 'text-slate-300 hover:bg-[#20232b]'
                  }`}
                >
                  <div className="mt-0.5 shrink-0">
                    <BookOpen size={13} className={isSelected ? 'text-sky-400' : 'text-slate-500'} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-sky-300">
                        /{skill.name}
                      </span>
                      {skill.scope === 'workspace' && (
                        <span className="text-[9px] px-1 py-0.2 rounded bg-emerald-950/60 border border-emerald-800/50 text-emerald-300">
                          workspace
                        </span>
                      )}
                      {skill.scope === 'claude-global' && (
                        <span className="text-[9px] px-1 py-0.2 rounded bg-purple-950/60 border border-purple-800/50 text-purple-300">
                          claude
                        </span>
                      )}
                      {skill.scope === 'app-global' && (
                        <span className="text-[9px] px-1 py-0.2 rounded bg-sky-950/60 border border-sky-800/50 text-sky-300">
                          global
                        </span>
                      )}
                      {skill.scope === 'claude-plugin' && (
                        <span className="text-[9px] px-1 py-0.2 rounded bg-amber-950/60 border border-amber-800/50 text-amber-300">
                          plugin
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-400 truncate mt-0.5">
                      {skill.description || 'No description available'}
                    </p>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Quick Action Pills */}
      <div className="flex items-center flex-wrap gap-2 mb-2 text-[11px]">
        {isPaused && (
          <span role="status" className="text-amber-300" title="The previous run paused and needs a user follow-up">
            Previous run paused. Review the timeline before continuing.
          </span>
        )}
        {/* Workspace Path Picker */}
        <button
          onClick={handleSelectFolder}
          className="flex items-center gap-1.5 px-2 py-0.5 rounded cursor-pointer transition border text-[11px] select-none bg-[#1e2127] text-slate-300 hover:text-slate-100 border-[#2c3038] hover:bg-[#2a2f38] max-w-xs truncate"
          title={workspacePath ? `Workspace: ${workspacePath} (click to change)` : 'Click to select workspace folder'}
        >
          <FolderOpen size={11} className="text-amber-400 shrink-0" />
          <span className="truncate">{workspacePath || 'Select workspace...'}</span>
        </button>

        {/* File Selector Toggle */}
        <button
          onClick={handleToggleSuggest}
          className={`flex items-center gap-1.5 px-2 py-0.5 rounded cursor-pointer transition border text-[11px] select-none ${
            suggestEnabled
              ? 'bg-[#1e2127] text-sky-300 border-sky-500/40 hover:bg-[#2a2f38]'
              : 'bg-[#1e2127] text-slate-400 border-[#2c3038] hover:bg-[#2a2f38] hover:text-slate-300'
          }`}
          title={
            suggestEnabled
              ? 'Automatic BM25 + gemini-decision-1 file selector is ON (click to disable)'
              : 'Automatic file selector is OFF (click to enable)'
          }
        >
          <Sparkles size={11} className={suggestEnabled ? 'text-sky-400' : 'text-slate-400'} />
          <span>File Selector: {suggestEnabled ? 'ON' : 'OFF'}</span>
        </button>

        {/* Always Ask WebChat LLM Toggle */}
        <button
          onClick={handleToggleAlwaysWebChat}
          className={`flex items-center gap-1.5 px-2 py-0.5 rounded cursor-pointer transition border text-[11px] select-none ${
            alwaysAskWebChat
              ? 'bg-[#1e2127] text-emerald-300 border-emerald-500/40 hover:bg-[#2a2f38]'
              : 'bg-[#1e2127] text-slate-400 border-[#2c3038] hover:bg-[#2a2f38] hover:text-slate-300'
          }`}
          title={
            alwaysAskWebChat
              ? 'Always send prompts to Web Chat LLM (skips local MITM direct answers/actions)'
              : 'Auto triage: MITM coordinator may handle simple tasks locally (click to always ask Web Chat)'
          }
        >
          <MessageSquare size={11} className={alwaysAskWebChat ? 'text-emerald-400' : 'text-slate-400'} />
          <span>Always WebChat: {alwaysAskWebChat ? 'ON' : 'OFF'}</span>
        </button>

        {/* Skills Manager Pill */}
        <button
          onClick={() => openModal('skills')}
          className="flex items-center gap-1.5 px-2 py-0.5 rounded cursor-pointer transition border text-[11px] select-none bg-[#1e2127] text-slate-300 hover:text-slate-100 border-[#2c3038] hover:bg-[#2a2f38]"
          title="Open Skills Manager"
        >
          <BookOpen size={11} className="text-pink-400 shrink-0" />
          <span>{skills.length} Skills</span>
        </button>

        {!isRunning && (
          <>
            <button
              onClick={() => void retryLastTurn()}
              className="flex items-center gap-1.5 px-2 py-0.5 rounded cursor-pointer transition border text-[11px] select-none bg-[#1e2127] text-slate-300 hover:text-slate-100 border-[#2c3038] hover:bg-[#2a2f38]"
              title="Re-send the last user message"
            >
              <RotateCcw size={11} className="text-emerald-400 shrink-0" />
              <span>Retry</span>
            </button>
            <button
              onClick={() => {
                if (window.confirm('Restore the workspace to the last checkpoint? This overwrites current files.')) {
                  void rollbackLastTurn()
                }
              }}
              className="flex items-center gap-1.5 px-2 py-0.5 rounded cursor-pointer transition border text-[11px] select-none bg-[#1e2127] text-slate-300 hover:text-slate-100 border-[#2c3038] hover:bg-[#2a2f38]"
              title="Restore the last checkpoint"
            >
              <Undo2 size={11} className="text-amber-400 shrink-0" />
              <span>Rollback</span>
            </button>
          </>
        )}

        <button
          onClick={() => void toggleTrace()}
          className="flex items-center gap-1.5 px-2 py-0.5 rounded cursor-pointer transition border text-[11px] select-none bg-[#1e2127] text-slate-300 hover:text-slate-100 border-[#2c3038] hover:bg-[#2a2f38]"
          title="Show the copyable run trace"
        >
          <ScrollText size={11} className="text-sky-400 shrink-0" />
          <span>Trace</span>
        </button>

        <span className="text-slate-400 text-[10px] ml-auto">
          Enter to send • Shift+Enter for newline
        </span>
      </div>

      {showTrace && (
        <pre className="mb-2 max-h-40 overflow-auto rounded border border-[#2c3038] bg-[#0f1115] p-2 text-[10px] text-slate-300 whitespace-pre-wrap select-text">
          {trace || '(no trace entries yet)'}
        </pre>
      )}

      <div className="relative flex items-end gap-2 bg-[#16181d] border border-[#2c3038] rounded-lg p-2 focus-within:border-sky-500 focus-within:ring-1 focus-within:ring-sky-500/40 transition">
        <textarea
          ref={textareaRef}
          value={text}
          onChange={handleInput}
          onKeyDown={handleKeyDown}
          aria-label="Agent prompt input"
          aria-autocomplete="list"
          aria-expanded={matchingSkills.length > 0}
          placeholder={
            isRunning
              ? 'Queue a steering message for after the current run...'
              : 'Ask agent to inspect, fix, or build anything... (type / for skills)'
          }
          rows={1}
          className="flex-1 bg-transparent resize-none text-xs text-slate-100 placeholder-slate-500 focus:outline-none leading-relaxed max-h-40 caret-sky-400"
        />

        {isRunning && (
          <button
            onClick={abortAgent}
            className="flex items-center gap-1 bg-rose-600 hover:bg-rose-500 text-white px-3 py-1.5 rounded text-xs font-medium cursor-pointer transition shrink-0 focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:outline-none"
            title="Abort current execution"
            aria-label="Abort task execution"
          >
            <Square size={13} fill="currentColor" />
            <span>Abort</span>
          </button>
        )}

        <button
          onClick={handleSubmit}
          disabled={!text.trim()}
          className="flex items-center gap-1 bg-sky-600 hover:bg-sky-500 disabled:opacity-40 disabled:hover:bg-sky-600 text-white px-3 py-1.5 rounded text-xs font-medium cursor-pointer transition shrink-0 focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:outline-none"
          aria-label={isRunning ? 'Queue message behind the active run' : 'Send prompt to agent'}
          title={isRunning ? 'Queue this message to run after the current task' : 'Send prompt'}
        >
          <Send size={13} />
          <span>{isRunning ? 'Queue' : 'Send'}</span>
        </button>
      </div>
    </div>
  )
}
