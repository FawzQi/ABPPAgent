import React, { useEffect, useState } from 'react'
import { X, Wrench, Terminal, FileText, Search, Network, FileEdit, Clock, Sliders, Zap, Check, Sparkles, Key, Eye, EyeOff, ExternalLink, RotateCcw, AlertTriangle, BookOpen, Plus, Trash2, Folder, RefreshCw, Download, FileCode, MousePointerClick } from 'lucide-react'
import { useToolsStore } from '../../stores/tools-store'
import { useSessionStore } from '../../stores/session-store'
import { useTargetStore } from '../../stores/target-store'
import { CoordsTab } from './CoordsTab'
import type { CustomToolsConfig, FileSuggestionSettings, AiProviderId, ChatProviderId, AiProviderInfo, PromptKey, AllPromptsInfo, AgentSkill, SkillScope, SkillInstallRequest } from '@shared/types'

export const CustomToolsModal: React.FC = () => {
  const { isOpen, config, closeModal, toggleTool, loadConfig, activeTab, setActiveTab, skills, setSkills, loadSkills } = useToolsStore()
  const { activeSession, updateDelays } = useSessionStore()
  const targets = useTargetStore((s) => s.targets)

  const [suggestSettings, setSuggestSettings] = useState<FileSuggestionSettings | null>(null)
  const [aiProviders, setAiProviders] = useState<AiProviderInfo[]>([])
  const [selectedProvider, setSelectedProvider] = useState<ChatProviderId>('deepseek')
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [showApiKey, setShowApiKey] = useState(false)
  const [keySavedMessage, setKeySavedMessage] = useState(false)

  const [typesafeKeyDraft, setTypesafeKeyDraft] = useState('')
  const [showTypesafeKey, setShowTypesafeKey] = useState(false)
  const [typesafeSavedMessage, setTypesafeSavedMessage] = useState(false)

  const [promptsData, setPromptsData] = useState<AllPromptsInfo | null>(null)
  const [activePromptKey, setActivePromptKey] = useState<PromptKey>('basePrompt')
  const [promptDrafts, setPromptDrafts] = useState<Record<PromptKey, string>>({
    basePrompt: '',
    perTurnSuffix: '',
    recoveryPrompt: '',
  })
  const [promptSavedMessage, setPromptSavedMessage] = useState<Record<PromptKey, boolean>>({
    basePrompt: false,
    perTurnSuffix: false,
    recoveryPrompt: false,
  })
  const [resetAllMessage, setResetAllMessage] = useState(false)

  // Skills state
  const [skillsSearch, setSkillsSearch] = useState('')
  const [skillsScopeFilter, setSkillsScopeFilter] = useState<'all' | SkillScope>('all')
  const [selectedSkillPreview, setSelectedSkillPreview] = useState<AgentSkill | null>(null)
  const [previewContent, setPreviewContent] = useState<string>('')
  const [isLoadingPreview, setIsLoadingPreview] = useState(false)

  const [isInstallModalOpen, setIsInstallModalOpen] = useState(false)
  const [installSourceType, setInstallSourceType] = useState<'git' | 'local' | 'create'>('git')
  const [installGitUrl, setInstallGitUrl] = useState('')
  const [installLocalPath, setInstallLocalPath] = useState('')
  const [installName, setInstallName] = useState('')
  const [installDescription, setInstallDescription] = useState('')
  const [installScope, setInstallScope] = useState<'app-global' | 'workspace'>('app-global')
  const [installError, setInstallError] = useState<string | null>(null)
  const [isInstalling, setIsInstalling] = useState(false)

  const cooldownTimer = activeSession?.delays?.cooldownTimerMs ?? activeSession?.delays?.sendPromptDelayMs ?? 3000
  const cooldownRandomMin = activeSession?.delays?.cooldownRandomDelayMinMs ?? 0
  const cooldownRandomMax = activeSession?.delays?.cooldownRandomDelayMaxMs ?? 1000
  const sendDelay = activeSession?.delays?.sendDelayMs ?? activeSession?.delays?.interactionDelayMs ?? 1000
  const sendRandomMin = activeSession?.delays?.sendRandomDelayMinMs ?? 50
  const sendRandomMax = activeSession?.delays?.sendRandomDelayMaxMs ?? 150
  const toolExecutionDelay = activeSession?.delays?.toolExecutionDelayMs ?? 150

  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        closeModal()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, closeModal])

  useEffect(() => {
    if (activeSession?.id) {
      loadConfig(activeSession.id)
    }
  }, [activeSession?.id])

  useEffect(() => {
    if (isOpen && window.agentApi) {
      window.agentApi.getFileSuggestionSettings().then((s) => {
        setSuggestSettings(s)
        const prov = (s.hydeProvider || s.provider || 'deepseek') as ChatProviderId
        setSelectedProvider(prov === ('typesafe' as any) ? 'deepseek' : prov)
      }).catch(() => {})
      window.agentApi.getAiProviders().then((p) => {
        setAiProviders(p)
      }).catch(() => {})
      if (window.agentApi.getPrompts) {
        window.agentApi.getPrompts().then((data) => {
          setPromptsData(data)
          setPromptDrafts({
            basePrompt: data.basePrompt.current,
            perTurnSuffix: data.perTurnSuffix.current,
            recoveryPrompt: data.recoveryPrompt.current,
          })
        }).catch(() => {})
      }

      loadSkills(activeSession?.workspacePath).catch(() => {})
    }
  }, [isOpen, activeSession?.workspacePath])

  if (!isOpen) return null

  const handleToggle = (key: keyof CustomToolsConfig) => {
    if (activeSession?.id) {
      toggleTool(activeSession.id, key)
    }
  }

  const handleCooldownTimerChange = (val: number) => {
    updateDelays({
      cooldownTimerMs: Math.max(500, Math.min(15000, val)),
      cooldownRandomDelayMinMs: cooldownRandomMin,
      cooldownRandomDelayMaxMs: cooldownRandomMax,
      sendDelayMs: sendDelay,
      sendRandomDelayMinMs: sendRandomMin,
      sendRandomDelayMaxMs: sendRandomMax,
      toolExecutionDelayMs: toolExecutionDelay,
      sendPromptDelayMs: Math.max(500, Math.min(15000, val)),
      interactionDelayMs: sendDelay,
    })
  }

  const handleCooldownRandomMinChange = (val: number) => {
    const clampedMin = Math.max(0, Math.min(10000, val))
    const clampedMax = Math.max(clampedMin, cooldownRandomMax)
    updateDelays({
      cooldownTimerMs: cooldownTimer,
      cooldownRandomDelayMinMs: clampedMin,
      cooldownRandomDelayMaxMs: clampedMax,
      sendDelayMs: sendDelay,
      sendRandomDelayMinMs: sendRandomMin,
      sendRandomDelayMaxMs: sendRandomMax,
      toolExecutionDelayMs: toolExecutionDelay,
      sendPromptDelayMs: cooldownTimer,
      interactionDelayMs: sendDelay,
    })
  }

  const handleCooldownRandomMaxChange = (val: number) => {
    const clampedMax = Math.max(0, Math.min(10000, val))
    const clampedMin = Math.min(clampedMax, cooldownRandomMin)
    updateDelays({
      cooldownTimerMs: cooldownTimer,
      cooldownRandomDelayMinMs: clampedMin,
      cooldownRandomDelayMaxMs: clampedMax,
      sendDelayMs: sendDelay,
      sendRandomDelayMinMs: sendRandomMin,
      sendRandomDelayMaxMs: sendRandomMax,
      toolExecutionDelayMs: toolExecutionDelay,
      sendPromptDelayMs: cooldownTimer,
      interactionDelayMs: sendDelay,
    })
  }

  const handleSendDelayChange = (val: number) => {
    updateDelays({
      cooldownTimerMs: cooldownTimer,
      cooldownRandomDelayMinMs: cooldownRandomMin,
      cooldownRandomDelayMaxMs: cooldownRandomMax,
      sendDelayMs: Math.max(100, Math.min(10000, val)),
      sendRandomDelayMinMs: sendRandomMin,
      sendRandomDelayMaxMs: sendRandomMax,
      toolExecutionDelayMs: toolExecutionDelay,
      sendPromptDelayMs: cooldownTimer,
      interactionDelayMs: Math.max(100, Math.min(10000, val)),
    })
  }

  const handleSendRandomMinChange = (val: number) => {
    const clampedMin = Math.max(0, Math.min(5000, val))
    const clampedMax = Math.max(clampedMin, sendRandomMax)
    updateDelays({
      cooldownTimerMs: cooldownTimer,
      cooldownRandomDelayMinMs: cooldownRandomMin,
      cooldownRandomDelayMaxMs: cooldownRandomMax,
      sendDelayMs: sendDelay,
      sendRandomDelayMinMs: clampedMin,
      sendRandomDelayMaxMs: clampedMax,
      toolExecutionDelayMs: toolExecutionDelay,
      sendPromptDelayMs: cooldownTimer,
      interactionDelayMs: sendDelay,
    })
  }

  const handleSendRandomMaxChange = (val: number) => {
    const clampedMax = Math.max(0, Math.min(5000, val))
    const clampedMin = Math.min(clampedMax, sendRandomMin)
    updateDelays({
      cooldownTimerMs: cooldownTimer,
      cooldownRandomDelayMinMs: cooldownRandomMin,
      cooldownRandomDelayMaxMs: cooldownRandomMax,
      sendDelayMs: sendDelay,
      sendRandomDelayMinMs: clampedMin,
      sendRandomDelayMaxMs: clampedMax,
      toolExecutionDelayMs: toolExecutionDelay,
      sendPromptDelayMs: cooldownTimer,
      interactionDelayMs: sendDelay,
    })
  }

  const handleToolExecutionDelayChange = (val: number) => {
    updateDelays({
      cooldownTimerMs: cooldownTimer,
      cooldownRandomDelayMinMs: cooldownRandomMin,
      cooldownRandomDelayMaxMs: cooldownRandomMax,
      sendDelayMs: sendDelay,
      sendRandomDelayMinMs: sendRandomMin,
      sendRandomDelayMaxMs: sendRandomMax,
      toolExecutionDelayMs: Math.max(25, Math.min(3000, val)),
      sendPromptDelayMs: cooldownTimer,
      interactionDelayMs: sendDelay,
    })
  }

  const applyPreset = (
    cooldownMs: number,
    randomMinMs: number,
    randomMaxMs: number,
    sendMs: number,
    sendMinMs: number,
    sendMaxMs: number,
    toolMs: number
  ) => {
    updateDelays({
      cooldownTimerMs: cooldownMs,
      cooldownRandomDelayMinMs: randomMinMs,
      cooldownRandomDelayMaxMs: randomMaxMs,
      sendDelayMs: sendMs,
      sendRandomDelayMinMs: sendMinMs,
      sendRandomDelayMaxMs: sendMaxMs,
      toolExecutionDelayMs: toolMs,
      sendPromptDelayMs: cooldownMs,
      interactionDelayMs: sendMs,
    })
  }

  const handleUpdateSuggest = async (updates: any) => {
    if (!window.agentApi) return
    const updated = await window.agentApi.saveFileSuggestionSettings(updates)
    setSuggestSettings(updated)
  }

  const handleSaveApiKey = async () => {
    if (!window.agentApi || !apiKeyDraft.trim()) return
    const updated = await window.agentApi.saveFileSuggestionSettings({
      apiKey: { provider: selectedProvider, key: apiKeyDraft.trim() },
    })
    setSuggestSettings(updated)
    setApiKeyDraft('')
    setKeySavedMessage(true)
    setTimeout(() => setKeySavedMessage(false), 3000)
  }

  const handleClearApiKey = async () => {
    if (!window.agentApi) return
    const updated = await window.agentApi.saveFileSuggestionSettings({
      apiKey: { provider: selectedProvider, key: '' },
    })
    setSuggestSettings(updated)
    setApiKeyDraft('')
  }

  const handleSaveTypesafeKey = async () => {
    if (!window.agentApi || !typesafeKeyDraft.trim()) return
    const updated = await window.agentApi.saveFileSuggestionSettings({
      apiKey: { provider: 'typesafe', key: typesafeKeyDraft.trim() },
    })
    setSuggestSettings(updated)
    setTypesafeKeyDraft('')
    setTypesafeSavedMessage(true)
    setTimeout(() => setTypesafeSavedMessage(false), 3000)
  }

  const handleClearTypesafeKey = async () => {
    if (!window.agentApi) return
    const updated = await window.agentApi.saveFileSuggestionSettings({
      apiKey: { provider: 'typesafe', key: '' },
    })
    setSuggestSettings(updated)
    setTypesafeKeyDraft('')
  }

  const handleSavePrompt = async (key: PromptKey) => {
    if (!window.agentApi?.savePrompt) return
    const draft = promptDrafts[key] ?? ''
    const updated = await window.agentApi.savePrompt(key, draft)
    setPromptsData(updated)
    setPromptDrafts((prev) => ({ ...prev, [key]: updated[key].current }))
    setPromptSavedMessage((prev) => ({ ...prev, [key]: true }))
    setTimeout(() => setPromptSavedMessage((prev) => ({ ...prev, [key]: false })), 2500)
  }

  const handleResetPrompt = async (key: PromptKey) => {
    if (!window.agentApi?.resetPrompt) return
    const updated = await window.agentApi.resetPrompt(key)
    setPromptsData(updated)
    setPromptDrafts((prev) => ({ ...prev, [key]: updated[key].current }))
    setPromptSavedMessage((prev) => ({ ...prev, [key]: true }))
    setTimeout(() => setPromptSavedMessage((prev) => ({ ...prev, [key]: false })), 2500)
  }

  const handleResetAllPrompts = async () => {
    if (!window.agentApi?.resetAllPrompts) return
    const updated = await window.agentApi.resetAllPrompts()
    setPromptsData(updated)
    setPromptDrafts({
      basePrompt: updated.basePrompt.current,
      perTurnSuffix: updated.perTurnSuffix.current,
      recoveryPrompt: updated.recoveryPrompt.current,
    })
    setResetAllMessage(true)
    setTimeout(() => setResetAllMessage(false), 2500)
  }

  const insertPromptPlaceholder = (placeholder: string) => {
    setPromptDrafts((prev) => ({
      ...prev,
      [activePromptKey]: prev[activePromptKey] ? `${prev[activePromptKey]}\n${placeholder}` : placeholder,
    }))
  }

  const handleToggleSkill = async (skillId: string, currentEnabled: boolean) => {
    if (!window.agentApi?.toggleSkill) return
    const updated = await window.agentApi.toggleSkill(skillId, !currentEnabled, activeSession?.workspacePath)
    setSkills(updated)
  }

  const handleToggleAllSkills = async (enable: boolean) => {
    if (!window.agentApi?.toggleAllSkills) return
    const updated = await window.agentApi.toggleAllSkills(enable, activeSession?.workspacePath)
    setSkills(updated)
  }

  const handlePreviewSkill = async (skill: AgentSkill) => {
    setSelectedSkillPreview(skill)
    setIsLoadingPreview(true)
    try {
      if (window.agentApi?.getSkillContent) {
        const content = await window.agentApi.getSkillContent(skill.id, activeSession?.workspacePath)
        setPreviewContent(content)
      }
    } catch (err: any) {
      setPreviewContent(`Error reading skill content: ${err.message}`)
    } finally {
      setIsLoadingPreview(false)
    }
  }

  const handlePickLocalDir = async () => {
    if (!window.agentApi?.pickLocalSkillDirectory) return
    const picked = await window.agentApi.pickLocalSkillDirectory()
    if (picked) {
      setInstallLocalPath(picked)
    }
  }

  const handleExecuteInstall = async () => {
    if (!window.agentApi?.installSkill) return
    setInstallError(null)
    setIsInstalling(true)

    try {
      let req: SkillInstallRequest
      if (installSourceType === 'git') {
        if (!installGitUrl.trim()) throw new Error('Please enter a Git repository URL')
        req = { sourceType: 'git', gitUrl: installGitUrl.trim(), targetScope: installScope }
      } else if (installSourceType === 'local') {
        if (!installLocalPath.trim()) throw new Error('Please select a local folder or SKILL.md file')
        req = { sourceType: 'local-folder', localPath: installLocalPath.trim(), targetScope: installScope }
      } else {
        if (!installName.trim()) throw new Error('Skill name is required')
        req = {
          sourceType: 'create',
          name: installName.trim(),
          description: installDescription.trim(),
          targetScope: installScope,
        }
      }

      await window.agentApi.installSkill(req, activeSession?.workspacePath)
      await loadSkills(activeSession?.workspacePath)
      setIsInstallModalOpen(false)
      setInstallGitUrl('')
      setInstallLocalPath('')
      setInstallName('')
      setInstallDescription('')
    } catch (err: any) {
      setInstallError(err.message || 'Failed to install skill')
    } finally {
      setIsInstalling(false)
    }
  }

  const handleDeleteSkill = async (skill: AgentSkill) => {
    if (!window.agentApi?.deleteSkill) return
    const confirmed = window.confirm(`Are you sure you want to delete skill "${skill.name}"? This will remove its files from disk.`)
    if (!confirmed) return

    try {
      // Optimistically remove from state immediately
      setSkills(skills.filter((s) => s.id !== skill.id))
      if (selectedSkillPreview?.id === skill.id) {
        setSelectedSkillPreview(null)
      }

      const success = await window.agentApi.deleteSkill(skill.id, activeSession?.workspacePath)
      if (!success) {
        throw new Error(`Failed to delete skill "${skill.name}".`)
      }
      await loadSkills(activeSession?.workspacePath)
    } catch (err: any) {
      alert(`Could not delete skill: ${err.message}`)
      await loadSkills(activeSession?.workspacePath)
    }
  }

  const handleOpenSkillsFolder = async (scope: SkillScope) => {
    if (!window.agentApi?.openSkillsFolder) return
    await window.agentApi.openSkillsFolder(scope, activeSession?.workspacePath)
  }

  const filteredSkills = skills.filter((skill) => {
    const matchesScope = skillsScopeFilter === 'all' || skill.scope === skillsScopeFilter
    const query = skillsSearch.trim().toLowerCase()
    const matchesSearch =
      !query ||
      skill.name.toLowerCase().includes(query) ||
      skill.description.toLowerCase().includes(query)
    return matchesScope && matchesSearch
  })

  const toolItems = [
    {
      key: 'enableSkills' as const,
      label: 'Agent Skills Integration',
      description: 'Enables auto-discovery and autonomous execution of Claude Code and ABPPAgent skills (read_skill tool).',
      tools: ['read_skill'],
      icon: <BookOpen size={16} className="text-pink-400" />,
      checked: config.enableSkills !== false,
    },
    {
      key: 'enableGitnexus' as const,
      label: 'GitNexus Semantic Graph (CLI)',
      description: 'Allows agent to execute gitnexus query and gitnexus context for symbol graphs.',
      tools: ['gitnexus_query', 'gitnexus_context'],
      icon: <Network size={16} className="text-indigo-400" />,
      checked: config.enableGitnexus,
    },
    {
      key: 'enableGrep' as const,
      label: 'Grep Search (CLI)',
      description: 'Allows agent to run fast regex code searches across files using grep -rnE.',
      tools: ['grep_search'],
      icon: <Search size={16} className="text-amber-400" />,
      checked: config.enableGrep,
    },
    {
      key: 'enableFullFile' as const,
      label: 'Whole-File Read & Copy to Chat',
      description: 'Allows agent to read full files without line pagination and copy entire files to web chat.',
      tools: ['read_file_full', 'copy_file_to_chat'],
      icon: <FileText size={16} className="text-emerald-400" />,
      checked: config.enableFullFile,
    },
    {
      key: 'enableRunCommand' as const,
      label: 'Terminal Commands',
      description: 'Allows agent to run arbitrary shell commands in the workspace.',
      tools: ['run_command'],
      icon: <Terminal size={16} className="text-sky-400" />,
      checked: config.enableRunCommand,
    },
    {
      key: 'enableFileMutation' as const,
      label: 'File Mutations (Write & Edit)',
      description: 'Allows agent to write new files and surgically replace text blocks in existing files.',
      tools: ['write_file', 'replace_file_content'],
      icon: <FileEdit size={16} className="text-purple-400" />,
      checked: config.enableFileMutation,
    },
    {
      key: 'enablePostWriteCheck' as const,
      label: 'Post-write Typecheck',
      description: 'After file edits, runs tsc --noEmit in the workspace and appends errors to the tool result.',
      tools: ['tsc --noEmit'],
      icon: <Check size={16} className="text-rose-400" />,
      checked: !!config.enablePostWriteCheck,
    },
  ]

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="session-settings-title"
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className={`w-full ${activeTab === 'skills' || activeTab === 'prompt' ? 'max-w-3xl' : 'max-w-xl'} max-h-[85vh] bg-[#1e2127] border border-[#2c3038] rounded-lg shadow-2xl flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150`}>
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#2c3038] bg-[#16181d]">
          <div className="flex items-center gap-2">
            <div className="p-1 rounded bg-sky-600/20 text-sky-400 border border-sky-500/30">
              <Sliders size={16} />
            </div>
            <div>
              <h2 id="session-settings-title" className="text-sm font-semibold text-slate-100">Session Settings & Tools</h2>
              <p className="text-[11px] text-slate-400">Configure agent capabilities, pacing & prompt delays</p>
            </div>
          </div>
          <button
            onClick={closeModal}
            aria-label="Close settings dialog"
            className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-[#2a2f38] transition cursor-pointer focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:outline-none"
          >
            <X size={16} />
          </button>
        </div>

        {/* Tab Navigation */}
        <div className="flex border-b border-[#2c3038] bg-[#16181d] px-4 pt-1 gap-2">
          <button
            onClick={() => setActiveTab('tools')}
            className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition cursor-pointer ${
              activeTab === 'tools'
                ? 'border-sky-500 text-sky-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Wrench size={13} />
            <span>Custom Tools</span>
          </button>
          <button
            onClick={() => setActiveTab('delays')}
            className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition cursor-pointer ${
              activeTab === 'delays'
                ? 'border-sky-500 text-sky-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Clock size={13} />
            <span>Pacing & Delays</span>
          </button>
          <button
            onClick={() => setActiveTab('suggest')}
            className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition cursor-pointer ${
              activeTab === 'suggest'
                ? 'border-sky-500 text-sky-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Sparkles size={13} />
            <span>File Suggestion</span>
          </button>
          <button
            onClick={() => setActiveTab('prompt')}
            className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition cursor-pointer ${
              activeTab === 'prompt'
                ? 'border-sky-500 text-sky-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <FileText size={13} />
            <span>Prompts</span>
          </button>
          <button
            onClick={() => setActiveTab('skills')}
            className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition cursor-pointer ${
              activeTab === 'skills'
                ? 'border-sky-500 text-sky-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <BookOpen size={13} />
            <span>Skills</span>
            {skills.length > 0 && (
              <span className="px-1.5 py-0.2 bg-[#2c3038] text-[10px] text-slate-300 rounded-full">
                {skills.filter((s) => s.enabled).length}
              </span>
            )}
          </button>
          <button
            onClick={() => setActiveTab('coords')}
            className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition cursor-pointer ${
              activeTab === 'coords'
                ? 'border-sky-500 text-sky-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <MousePointerClick size={13} />
            <span>Coordinates</span>
          </button>
        </div>

        {/* Modal Body */}
        {activeTab === 'tools' && (
          <div className="p-4 space-y-3 max-h-[65vh] overflow-y-auto">
            {toolItems.map((item) => (
              <div
                key={item.key}
                onClick={() => handleToggle(item.key)}
                className={`flex items-start gap-3 p-3 rounded-lg border transition cursor-pointer select-none ${
                  item.checked
                    ? 'bg-[#1e2127] border-sky-500/60 text-slate-200'
                    : 'bg-[#16181d] border-[#2c3038] text-slate-400 hover:border-slate-600'
                }`}
              >
                <div className="mt-0.5 shrink-0">{item.icon}</div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-200">{item.label}</span>
                    <div
                      className={`w-9 h-5 flex items-center rounded-full p-0.5 transition-colors duration-200 ease-in-out ${
                        item.checked ? 'bg-sky-600' : 'bg-[#2c3038]'
                      }`}
                    >
                      <div
                        className={`bg-white w-4 h-4 rounded-full shadow-md transform transition-transform duration-200 ease-in-out ${
                          item.checked ? 'translate-x-4' : 'translate-x-0'
                        }`}
                      />
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">{item.description}</p>
                  <div className="flex flex-wrap gap-1 mt-2">
                    {item.tools.map((t) => (
                      <span
                        key={t}
                        className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#16181d] border border-[#2c3038] text-slate-400"
                      >
                        {t}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Tab 2: Pacing & Delays */}
        {activeTab === 'delays' && (
          <div className="p-4 space-y-4 max-h-[65vh] overflow-y-auto">
            {/* Delay 1: Cooldown Timer */}
            <div className="p-3.5 rounded-lg border border-[#2c3038] bg-[#16181d] space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Zap size={15} className="text-amber-400" />
                  <div>
                    <span className="text-xs font-semibold text-slate-200">Elapsed Cooldown Timer</span>
                    <p className="text-[11px] text-slate-400">
                      Timer starts when response is received from LLM; blocks next turn until elapsed
                    </p>
                  </div>
                </div>
                <div className="text-right">
                  <span className="text-xs font-mono font-bold text-amber-400">
                    {(cooldownTimer / 1000).toFixed(1)}s
                  </span>
                  <span className="text-[10px] text-slate-500 ml-1">
                    (+{cooldownRandomMin}-{cooldownRandomMax}ms random)
                  </span>
                </div>
              </div>

              <div>
                <span className="text-[10px] text-slate-400 block mb-1">Base Cooldown</span>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    min="500"
                    max="10000"
                    step="250"
                    value={cooldownTimer}
                    onChange={(e) => handleCooldownTimerChange(Number(e.target.value))}
                    className="flex-1 accent-sky-500 cursor-pointer h-1.5 bg-[#2c3038] rounded-lg"
                  />
                  <input
                    type="number"
                    min="500"
                    max="15000"
                    step="250"
                    value={cooldownTimer}
                    onChange={(e) => handleCooldownTimerChange(Number(e.target.value))}
                    className="w-20 px-2 py-1 bg-[#1e2127] border border-[#2c3038] rounded text-xs text-slate-200 text-right font-mono focus:outline-hidden focus:border-sky-500"
                  />
                </div>
              </div>

              {/* Random Delay Range (Jitter) */}
              <div className="pt-2 border-t border-[#22252c] space-y-2">
                <div className="flex items-center justify-between">
                  <div>
                    <span className="text-xs font-medium text-slate-300">Random Delay Range (Jitter)</span>
                    <p className="text-[10px] text-slate-500">
                      Adds a randomized delay between Min and Max to the elapsed cooldown timer
                    </p>
                  </div>
                  <span className="text-xs font-mono text-sky-400">
                    +{cooldownRandomMin}ms – {cooldownRandomMax}ms
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div>
                    <div className="flex items-center justify-between text-[10px] text-slate-400 mb-1">
                      <span>Min Random Delay</span>
                      <span className="font-mono text-slate-300">{cooldownRandomMin}ms</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        min="0"
                        max="5000"
                        step="100"
                        value={cooldownRandomMin}
                        onChange={(e) => handleCooldownRandomMinChange(Number(e.target.value))}
                        className="flex-1 accent-sky-500 cursor-pointer h-1.5 bg-[#2c3038] rounded-lg"
                      />
                      <input
                        type="number"
                        min="0"
                        max="10000"
                        step="100"
                        value={cooldownRandomMin}
                        onChange={(e) => handleCooldownRandomMinChange(Number(e.target.value))}
                        className="w-16 px-1.5 py-0.5 bg-[#1e2127] border border-[#2c3038] rounded text-[11px] text-slate-200 text-right font-mono focus:outline-hidden focus:border-sky-500"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-[10px] text-slate-400 mb-1">
                      <span>Max Random Delay</span>
                      <span className="font-mono text-slate-300">{cooldownRandomMax}ms</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        min="0"
                        max="10000"
                        step="100"
                        value={cooldownRandomMax}
                        onChange={(e) => handleCooldownRandomMaxChange(Number(e.target.value))}
                        className="flex-1 accent-sky-500 cursor-pointer h-1.5 bg-[#2c3038] rounded-lg"
                      />
                      <input
                        type="number"
                        min="0"
                        max="10000"
                        step="100"
                        value={cooldownRandomMax}
                        onChange={(e) => handleCooldownRandomMaxChange(Number(e.target.value))}
                        className="w-16 px-1.5 py-0.5 bg-[#1e2127] border border-[#2c3038] rounded text-[11px] text-slate-200 text-right font-mono focus:outline-hidden focus:border-sky-500"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Delay 2: Send Prompt Delay */}
            <div className="p-3.5 rounded-lg border border-[#2c3038] bg-[#16181d] space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Clock size={15} className="text-sky-400" />
                  <div>
                    <span className="text-xs font-semibold text-slate-200">Send Prompt Delay</span>
                    <p className="text-[11px] text-slate-400">
                      Pause after typing into web chat editor before clicking send (+ random jitter)
                    </p>
                  </div>
                </div>
                <div className="text-right">
                  <span className="text-xs font-mono font-bold text-sky-400">
                    {(sendDelay / 1000).toFixed(1)}s
                  </span>
                  <span className="text-[10px] text-slate-500 ml-1">
                    (+{sendRandomMin}-{sendRandomMax}ms random)
                  </span>
                </div>
              </div>

              <div>
                <span className="text-[10px] text-slate-400 block mb-1">Base Send Delay</span>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    min="200"
                    max="5000"
                    step="100"
                    value={sendDelay}
                    onChange={(e) => handleSendDelayChange(Number(e.target.value))}
                    className="flex-1 accent-sky-500 cursor-pointer h-1.5 bg-[#2c3038] rounded-lg"
                  />
                  <input
                    type="number"
                    min="100"
                    max="10000"
                    step="100"
                    value={sendDelay}
                    onChange={(e) => handleSendDelayChange(Number(e.target.value))}
                    className="w-20 px-2 py-1 bg-[#1e2127] border border-[#2c3038] rounded text-xs text-slate-200 text-right font-mono focus:outline-hidden focus:border-sky-500"
                  />
                </div>
              </div>

              {/* Random Delay Range (Jitter) */}
              <div className="pt-2 border-t border-[#22252c] space-y-2">
                <div className="flex items-center justify-between">
                  <div>
                    <span className="text-xs font-medium text-slate-300">Random Delay Range (Jitter)</span>
                    <p className="text-[10px] text-slate-500">
                      Adds a randomized delay between Min and Max before clicking send
                    </p>
                  </div>
                  <span className="text-xs font-mono text-sky-400">
                    +{sendRandomMin}ms – {sendRandomMax}ms
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div>
                    <div className="flex items-center justify-between text-[10px] text-slate-400 mb-1">
                      <span>Min Random Delay</span>
                      <span className="font-mono text-slate-300">{sendRandomMin}ms</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        min="0"
                        max="1000"
                        step="25"
                        value={sendRandomMin}
                        onChange={(e) => handleSendRandomMinChange(Number(e.target.value))}
                        className="flex-1 accent-sky-500 cursor-pointer h-1.5 bg-[#2c3038] rounded-lg"
                      />
                      <input
                        type="number"
                        min="0"
                        max="5000"
                        step="25"
                        value={sendRandomMin}
                        onChange={(e) => handleSendRandomMinChange(Number(e.target.value))}
                        className="w-16 px-1.5 py-0.5 bg-[#1e2127] border border-[#2c3038] rounded text-[11px] text-slate-200 text-right font-mono focus:outline-hidden focus:border-sky-500"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-[10px] text-slate-400 mb-1">
                      <span>Max Random Delay</span>
                      <span className="font-mono text-slate-300">{sendRandomMax}ms</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        min="0"
                        max="2000"
                        step="25"
                        value={sendRandomMax}
                        onChange={(e) => handleSendRandomMaxChange(Number(e.target.value))}
                        className="flex-1 accent-sky-500 cursor-pointer h-1.5 bg-[#2c3038] rounded-lg"
                      />
                      <input
                        type="number"
                        min="0"
                        max="5000"
                        step="25"
                        value={sendRandomMax}
                        onChange={(e) => handleSendRandomMaxChange(Number(e.target.value))}
                        className="w-16 px-1.5 py-0.5 bg-[#1e2127] border border-[#2c3038] rounded text-[11px] text-slate-200 text-right font-mono focus:outline-hidden focus:border-sky-500"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Delay 3: Tool Execution Delay */}
            <div className="p-3.5 rounded-lg border border-[#2c3038] bg-[#16181d] space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Sliders size={15} className="text-purple-400" />
                  <div>
                    <span className="text-xs font-semibold text-slate-200">Tool Execution Delay</span>
                    <p className="text-[11px] text-slate-400">
                      Pause between sequential tool calls for filesystem and process stability
                    </p>
                  </div>
                </div>
                <div className="text-right">
                  <span className="text-xs font-mono font-bold text-purple-400">
                    {toolExecutionDelay}ms
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <input
                  type="range"
                  min="50"
                  max="1000"
                  step="25"
                  value={toolExecutionDelay}
                  onChange={(e) => handleToolExecutionDelayChange(Number(e.target.value))}
                  className="flex-1 accent-sky-500 cursor-pointer h-1.5 bg-[#2c3038] rounded-lg"
                />
                <input
                  type="number"
                  min="25"
                  max="3000"
                  step="25"
                  value={toolExecutionDelay}
                  onChange={(e) => handleToolExecutionDelayChange(Number(e.target.value))}
                  className="w-20 px-2 py-1 bg-[#1e2127] border border-[#2c3038] rounded text-xs text-slate-200 text-right font-mono focus:outline-hidden focus:border-sky-500"
                />
              </div>
            </div>

            {/* Quick Presets */}
            <div className="pt-1">
              <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider block mb-2">
                Quick Presets
              </span>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => applyPreset(1000, 0, 500, 500, 0, 100, 100)}
                  className={`px-2.5 py-2 rounded border text-left transition cursor-pointer ${
                    cooldownTimer === 1000 &&
                    cooldownRandomMin === 0 &&
                    cooldownRandomMax === 500 &&
                    sendDelay === 500 &&
                    sendRandomMin === 0 &&
                    sendRandomMax === 100 &&
                    toolExecutionDelay === 100
                      ? 'border-sky-500 bg-sky-950/40 text-sky-300'
                      : 'border-[#2c3038] bg-[#16181d] text-slate-400 hover:border-slate-600 hover:text-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs font-medium">
                    <span>Fast</span>
                    {cooldownTimer === 1000 &&
                      cooldownRandomMin === 0 &&
                      cooldownRandomMax === 500 &&
                      sendDelay === 500 &&
                      sendRandomMin === 0 &&
                      sendRandomMax === 100 &&
                      toolExecutionDelay === 100 && <Check size={12} />}
                  </div>
                  <span className="text-[10px] text-slate-500 block mt-0.5">1.0s (+0-0.5s) / 0.5s (+0-0.1s) / 100ms</span>
                </button>

                <button
                  type="button"
                  onClick={() => applyPreset(3000, 0, 1000, 1000, 50, 150, 150)}
                  className={`px-2.5 py-2 rounded border text-left transition cursor-pointer ${
                    cooldownTimer === 3000 &&
                    cooldownRandomMin === 0 &&
                    cooldownRandomMax === 1000 &&
                    sendDelay === 1000 &&
                    sendRandomMin === 50 &&
                    sendRandomMax === 150 &&
                    toolExecutionDelay === 150
                      ? 'border-sky-500 bg-sky-950/40 text-sky-300'
                      : 'border-[#2c3038] bg-[#16181d] text-slate-400 hover:border-slate-600 hover:text-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs font-medium">
                    <span>Balanced</span>
                    {cooldownTimer === 3000 &&
                      cooldownRandomMin === 0 &&
                      cooldownRandomMax === 1000 &&
                      sendDelay === 1000 &&
                      sendRandomMin === 50 &&
                      sendRandomMax === 150 &&
                      toolExecutionDelay === 150 && <Check size={12} />}
                  </div>
                  <span className="text-[10px] text-slate-500 block mt-0.5">3.0s (+0-1.0s) / 1.0s (+50-150ms) / 150ms</span>
                </button>

                <button
                  type="button"
                  onClick={() => applyPreset(5000, 500, 2000, 2000, 100, 300, 250)}
                  className={`px-2.5 py-2 rounded border text-left transition cursor-pointer ${
                    cooldownTimer === 5000 &&
                    cooldownRandomMin === 500 &&
                    cooldownRandomMax === 2000 &&
                    sendDelay === 2000 &&
                    sendRandomMin === 100 &&
                    sendRandomMax === 300 &&
                    toolExecutionDelay === 250
                      ? 'border-sky-500 bg-sky-950/40 text-sky-300'
                      : 'border-[#2c3038] bg-[#16181d] text-slate-400 hover:border-slate-600 hover:text-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs font-medium">
                    <span>Safe</span>
                    {cooldownTimer === 5000 &&
                      cooldownRandomMin === 500 &&
                      cooldownRandomMax === 2000 &&
                      sendDelay === 2000 &&
                      sendRandomMin === 100 &&
                      sendRandomMax === 300 &&
                      toolExecutionDelay === 250 && <Check size={12} />}
                  </div>
                  <span className="text-[10px] text-slate-500 block mt-0.5">5.0s (+0.5-2.0s) / 2.0s (+0.1-0.3s) / 250ms</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Tab 3: File Suggestion (HyDE & Jev) */}
        {activeTab === 'suggest' && (
          <div className="p-4 space-y-4 max-h-[65vh] overflow-y-auto">
            {/* Master Toggle */}
            <div className="p-3 rounded-lg border border-[#2c3038] bg-[#16181d]">
              <label className="flex items-start gap-3 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={suggestSettings?.enabled ?? true}
                  onChange={(e) => handleUpdateSuggest({ enabled: e.target.checked })}
                  className="mt-0.5 size-4 rounded border-[#2c3038] bg-[#1e2127] text-sky-600 focus:ring-0 focus:ring-offset-0 accent-sky-500 cursor-pointer"
                />
                <div className="flex-1">
                  <div className="flex items-center gap-2">
                    <Sparkles size={14} className="text-sky-400" />
                    <span className="text-xs font-medium text-slate-200">
                      Enable Codebase Context & File Suggestions
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1">
                    Automatically scans the repository to inject project structure and relevant file contents into the prompt for higher accuracy.
                  </p>
                </div>
              </label>
            </div>

            {/* Pipeline Selector */}
            <div className="space-y-2">
              <label className="text-xs font-medium text-slate-300 block">
                File Suggestion Method
              </label>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                <div
                  onClick={() => handleUpdateSuggest({ method: 'gitnexus-bm25' })}
                  className={`p-3 rounded-lg border cursor-pointer transition select-none ${
                    (suggestSettings?.method ?? 'gitnexus-bm25') === 'gitnexus-bm25'
                      ? 'bg-sky-950/30 border-sky-500/80 text-slate-200'
                      : 'bg-[#16181d] border-[#2c3038] text-slate-400 hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-200">GitNexus + BM25</span>
                    {(suggestSettings?.method ?? 'gitnexus-bm25') === 'gitnexus-bm25' && (
                      <Check size={14} className="text-sky-400" />
                    )}
                  </div>
                  <span className="inline-block mt-1 px-1.5 py-0.5 rounded bg-emerald-950/60 border border-emerald-800/40 text-[10px] text-emerald-300 font-mono">
                    100% Offline • 0 Tokens
                  </span>
                  <p className="text-[11px] text-slate-400 mt-1.5">
                    Local recall using GitNexus graph query, BM25 shallow index, and git recency/co-change. No API calls or keys required.
                  </p>
                </div>

                <div
                  onClick={() => handleUpdateSuggest({ method: 'hyde-gitnexus-bm25-jev' })}
                  className={`p-3 rounded-lg border cursor-pointer transition select-none ${
                    suggestSettings?.method === 'hyde-gitnexus-bm25-jev'
                      ? 'bg-sky-950/30 border-sky-500/80 text-slate-200'
                      : 'bg-[#16181d] border-[#2c3038] text-slate-400 hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-200">HyDE + GitNexus + BM25 + Jev</span>
                    {suggestSettings?.method === 'hyde-gitnexus-bm25-jev' && (
                      <Check size={14} className="text-sky-400" />
                    )}
                  </div>
                  <span className="inline-block mt-1 px-1.5 py-0.5 rounded bg-sky-950/60 border border-sky-800/40 text-[10px] text-sky-300 font-mono">
                    AI Expansion & Precision Scoring
                  </span>
                  <p className="text-[11px] text-slate-400 mt-1.5">
                    Stage-1 HyDE AI expansion + local hybrid search + token-efficient skeletons + Jev calibrated 0–3 relevance scoring.
                  </p>
                </div>
              </div>
            </div>

            {/* HyDE Provider, Model & API Key Configuration */}
            <div className="p-3.5 rounded-lg border border-[#2c3038] bg-[#16181d] space-y-3.5">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                    <Key size={13} className="text-amber-400" />
                    HyDE Query Expansion Provider
                  </h3>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Chat model used for Stage-1 Hypothetical Document Embeddings (query expansion).
                  </p>
                </div>
              </div>

              {/* Provider Selection Pills (Excludes TypeSafe Jev) */}
              <div>
                <label className="text-[11px] font-medium text-slate-400 block mb-1.5">Select Chat Provider for HyDE</label>
                <div className="flex flex-wrap gap-1.5">
                  {(aiProviders.length > 0 ? aiProviders : [
                    { id: 'deepseek', label: 'DeepSeek', keyUrl: 'https://platform.deepseek.com/api_keys', models: ['deepseek-flash', 'deepseek-chat'] },
                    { id: 'groq', label: 'Groq', keyUrl: 'https://console.groq.com/keys', models: ['llama-3.3-70b-versatile'] },
                    { id: 'openai', label: 'OpenAI', keyUrl: 'https://platform.openai.com/api-keys', models: ['gpt-4o-mini', 'gpt-4o'] },
                    { id: 'openrouter', label: 'OpenRouter', keyUrl: 'https://openrouter.ai/keys', models: ['z-ai/glm-5.2:free'] },
                    { id: 'google', label: 'Google AI Studio', keyUrl: 'https://aistudio.google.com/apikey', models: ['gemini-2.0-flash'] },
                  ])
                    .filter((p) => p.id !== 'typesafe')
                    .map((p) => {
                      const isSelected = selectedProvider === p.id
                      const hasKey = suggestSettings?.hasApiKey[p.id as AiProviderId]
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setSelectedProvider(p.id as ChatProviderId)
                            handleUpdateSuggest({
                              hydeProvider: p.id as ChatProviderId,
                              provider: p.id as ChatProviderId,
                            })
                          }}
                          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium border transition cursor-pointer ${
                            isSelected
                              ? 'border-sky-500 bg-sky-950/60 text-sky-200'
                              : 'border-[#2c3038] bg-[#1e2127] text-slate-400 hover:border-slate-600 hover:text-slate-200'
                          }`}
                        >
                          <span>{p.label}</span>
                          {hasKey && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" title="Key Configured" />}
                        </button>
                      )
                    })}
                </div>
              </div>

              {/* Active Provider Details */}
              {(() => {
                const activeInfo = aiProviders.find((p) => p.id === selectedProvider)
                const hasKey = suggestSettings?.hasApiKey[selectedProvider]
                const currentModel =
                  suggestSettings?.hydeModel ||
                  suggestSettings?.modelByProvider[selectedProvider] ||
                  activeInfo?.models[0] ||
                  ''

                return (
                  <div className="pt-2 border-t border-[#2c3038] space-y-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-300 font-medium">{activeInfo?.label || selectedProvider}</span>
                      {activeInfo?.keyUrl && (
                        <a
                          href={activeInfo.keyUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center gap-1 text-[11px] text-sky-400 hover:text-sky-300 hover:underline"
                        >
                          <span>Get API Key</span>
                          <ExternalLink size={10} />
                        </a>
                      )}
                    </div>

                    {/* Model Configuration */}
                    <div>
                      <label className="text-[11px] font-medium text-slate-400 block mb-1">Model Name</label>
                      <input
                        type="text"
                        value={currentModel}
                        onChange={(e) =>
                          handleUpdateSuggest({
                            hydeModel: e.target.value,
                            model: { provider: selectedProvider, model: e.target.value },
                          })
                        }
                        placeholder="e.g. deepseek-flash"
                        className="w-full bg-[#1e2127] border border-[#2c3038] rounded px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-sky-500 font-mono"
                      />
                      {activeInfo && activeInfo.models.length > 1 && (
                        <div className="flex flex-wrap gap-1 mt-1.5">
                          {activeInfo.models.map((m) => (
                            <button
                              key={m}
                              type="button"
                              onClick={() =>
                                handleUpdateSuggest({
                                   hydeModel: m,
                                   model: { provider: selectedProvider, model: m },
                                })
                              }
                              className={`text-[10px] px-1.5 py-0.5 rounded border transition cursor-pointer ${
                                currentModel === m
                                  ? 'border-sky-500/70 bg-sky-950/40 text-sky-300'
                                  : 'border-[#2c3038] bg-[#1e2127] text-slate-400 hover:border-slate-600'
                              }`}
                            >
                              {m}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* API Key Input */}
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-[11px] font-medium text-slate-400">
                          API Key {hasKey && <span className="text-emerald-400 ml-1 font-normal">(✓ Saved)</span>}
                        </label>
                        {hasKey && (
                          <button
                            type="button"
                            onClick={handleClearApiKey}
                            className="text-[10px] text-rose-400 hover:text-rose-300 hover:underline cursor-pointer"
                          >
                            Remove Key
                          </button>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <div className="relative flex-1">
                          <input
                            type={showApiKey ? 'text' : 'password'}
                            value={apiKeyDraft}
                            onChange={(e) => setApiKeyDraft(e.target.value)}
                            placeholder={hasKey ? '••••••••••••••••••••••••••••••••' : 'Paste API key here...'}
                            className="w-full bg-[#1e2127] border border-[#2c3038] rounded px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-sky-500 font-mono pr-8"
                          />
                          <button
                            type="button"
                            onClick={() => setShowApiKey(!showApiKey)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300"
                          >
                            {showApiKey ? <EyeOff size={13} /> : <Eye size={13} />}
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={handleSaveApiKey}
                          disabled={!apiKeyDraft.trim()}
                          className={`px-3 py-1.5 rounded text-xs font-medium transition cursor-pointer shrink-0 ${
                            apiKeyDraft.trim()
                              ? 'bg-sky-600 hover:bg-sky-500 text-white'
                              : 'bg-[#2c3038] text-slate-500 cursor-not-allowed'
                          }`}
                        >
                          Save
                        </button>
                      </div>
                      {keySavedMessage && (
                        <p className="text-[10px] text-emerald-400 mt-1 flex items-center gap-1">
                          <Check size={11} /> Key encrypted and saved securely!
                        </p>
                      )}
                    </div>
                  </div>
                )
              })()}
            </div>

            {/* Dedicated TypeSafe (Jev) Precision Scoring Section */}
            <div className="p-3.5 rounded-lg border border-[#2c3038] bg-[#16181d] space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                      <Sparkles size={13} className="text-sky-400" />
                      TypeSafe (Jev) Precision Scoring
                    </h3>
                    {suggestSettings?.hasApiKey['typesafe'] ? (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-950/60 border border-emerald-800/40 text-[10px] text-emerald-300 font-mono">
                        ✓ Configured
                      </span>
                    ) : (
                      <span className="px-1.5 py-0.5 rounded bg-[#1e2127] border border-[#2c3038] text-[10px] text-slate-400 font-mono">
                        No API Key
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Jev is used exclusively for candidate precision scoring on a calibrated 0–3 relevance rubric.
                  </p>
                </div>
                <a
                  href="https://typesafe.ai/console"
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-1 text-[11px] text-sky-400 hover:text-sky-300 hover:underline"
                >
                  <span>Get Jev Key</span>
                  <ExternalLink size={10} />
                </a>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                <div className="p-2 rounded bg-[#1e2127] border border-[#2c3038]">
                  <span className="text-slate-400 block font-medium">Scoring Model:</span>
                  <span className="text-slate-200 font-mono">jev-latest</span>
                </div>
                <div className="p-2 rounded bg-[#1e2127] border border-[#2c3038]">
                  <span className="text-slate-400 block font-medium">Calibrated Inclusion:</span>
                  <span className="text-slate-200">Score ≥ 3 & Conf ≥ 85%</span>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-medium text-slate-400">
                    TypeSafe API Key {suggestSettings?.hasApiKey['typesafe'] && <span className="text-emerald-400 ml-1 font-normal">(✓ Saved)</span>}
                  </label>
                  {suggestSettings?.hasApiKey['typesafe'] && (
                    <button
                      type="button"
                      onClick={handleClearTypesafeKey}
                      className="text-[10px] text-rose-400 hover:text-rose-300 hover:underline cursor-pointer"
                    >
                      Remove Key
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <div className="relative flex-1">
                    <input
                      type={showTypesafeKey ? 'text' : 'password'}
                      value={typesafeKeyDraft}
                      onChange={(e) => setTypesafeKeyDraft(e.target.value)}
                      placeholder={suggestSettings?.hasApiKey['typesafe'] ? '••••••••••••••••••••••••••••••••' : 'Paste TypeSafe API key here...'}
                      className="w-full bg-[#1e2127] border border-[#2c3038] rounded px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-sky-500 font-mono pr-8"
                    />
                    <button
                      type="button"
                      onClick={() => setShowTypesafeKey(!showTypesafeKey)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300"
                    >
                      {showTypesafeKey ? <EyeOff size={13} /> : <Eye size={13} />}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={handleSaveTypesafeKey}
                    disabled={!typesafeKeyDraft.trim()}
                    className={`px-3 py-1.5 rounded text-xs font-medium transition cursor-pointer shrink-0 ${
                      typesafeKeyDraft.trim()
                        ? 'bg-sky-600 hover:bg-sky-500 text-white'
                        : 'bg-[#2c3038] text-slate-500 cursor-not-allowed'
                    }`}
                  >
                    Save
                  </button>
                </div>
                {typesafeSavedMessage && (
                  <p className="text-[10px] text-emerald-400 mt-1 flex items-center gap-1">
                    <Check size={11} /> TypeSafe key encrypted and saved securely!
                  </p>
                )}
              </div>
            </div>

            {/* HyDE Option when HyDE mode is chosen */}
            {suggestSettings?.method === 'hyde-gitnexus-bm25-jev' && (
              <div className="p-3 rounded-lg border border-[#2c3038] bg-[#16181d] space-y-2">
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={suggestSettings.enableHyde ?? true}
                    onChange={(e) => handleUpdateSuggest({ enableHyde: e.target.checked })}
                    className="size-3.5 rounded border-[#2c3038] bg-[#1e2127] text-sky-600 focus:ring-0 accent-sky-500 cursor-pointer"
                  />
                  <span className="text-xs font-medium text-slate-300">
                    Use HyDE AI Query Expansion (Hypothetical Document Embeddings)
                  </span>
                </label>
                <p className="text-[11px] text-slate-500 pl-5.5">
                  Translates high-level feature requests into concrete code identifiers and function names using a fast Stage-1 prompt.
                </p>
              </div>
            )}
          </div>
        )}

        {/* Tab 4: Universal Prompts Editor */}
        {activeTab === 'prompt' && (
          <div className="p-4 space-y-3.5 max-h-[65vh] overflow-y-auto">
            {/* Sub-tab Pill Navigation */}
            <div className="flex items-center gap-1.5 p-1 bg-[#16181d] rounded-lg border border-[#2c3038]">
              {[
                {
                  key: 'basePrompt' as PromptKey,
                  label: 'Initial System Prompt',
                  icon: <Terminal size={13} />,
                  isCustom: promptsData?.basePrompt?.isCustom,
                },
                {
                  key: 'perTurnSuffix' as PromptKey,
                  label: 'Per-Turn Format Rule',
                  icon: <FileText size={13} />,
                  isCustom: promptsData?.perTurnSuffix?.isCustom,
                },
                {
                  key: 'recoveryPrompt' as PromptKey,
                  label: 'Recovery Warning Prompt',
                  icon: <AlertTriangle size={13} />,
                  isCustom: promptsData?.recoveryPrompt?.isCustom,
                },
              ].map((tab) => {
                const isSelected = activePromptKey === tab.key
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setActivePromptKey(tab.key)}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-md text-xs font-medium transition cursor-pointer ${
                      isSelected
                        ? 'bg-sky-600 text-white shadow-xs'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-[#1e2127]'
                    }`}
                  >
                    {tab.icon}
                    <span className="truncate">{tab.label}</span>
                    {tab.isCustom && (
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${isSelected ? 'bg-amber-300' : 'bg-amber-400'}`}
                        title="Custom template active"
                      />
                    )}
                  </button>
                )
              })}
            </div>

            {/* Selected Prompt Content */}
            {(() => {
              const tabMeta = {
                basePrompt: {
                  title: 'Initial System Prompt',
                  desc: 'Sent on Turn 1 to Web Chat with workspace context, device environment, and concise coding rules (decoded locally by Ollama lfm3).',
                  placeholders: [
                    { tag: '{{workspacePath}}', desc: 'Workspace absolute path' },
                    { tag: '{{projectContext}}', desc: 'Auto-retrieved relevant files context' },
                  ],
                },
                perTurnSuffix: {
                  title: 'Per-Turn Reminder',
                  desc: 'Appended to each prompt sent to Web Chat as a brief reminder (patch-first, File: <path>, bash commands, ask if unsure).',
                  placeholders: [
                    { tag: '{{prompt}}', desc: 'Wraps incoming prompt (optional)' },
                  ],
                },
                recoveryPrompt: {
                  title: 'Recovery Follow-up Prompt',
                  desc: 'Sent when the local decoder cannot extract actionable edits, commands, file reads, or a final answer during recovery attempts (1..3).',
                  placeholders: [
                    { tag: '{{details}}', desc: 'Specific decoding issue or reason' },
                  ],
                },
              }[activePromptKey]

              const currentInfo = promptsData?.[activePromptKey]
              const isCustom = currentInfo?.isCustom ?? false
              const currentDraft = promptDrafts[activePromptKey] ?? ''
              const isSaved = promptSavedMessage[activePromptKey]

              return (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-slate-200">{tabMeta.title}</span>
                        {isCustom ? (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
                            Custom Active
                          </span>
                        ) : (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 border border-sky-500/30">
                            Default
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-400 mt-0.5">{tabMeta.desc}</p>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleResetPrompt(activePromptKey)}
                        className="px-2.5 py-1 text-xs text-slate-400 hover:text-slate-200 bg-[#16181d] hover:bg-[#2a2f38] border border-[#2c3038] rounded transition cursor-pointer"
                        title="Reset this prompt to default"
                      >
                        Reset Default
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSavePrompt(activePromptKey)}
                        className="flex items-center gap-1.5 px-3 py-1 text-xs font-medium bg-sky-600 hover:bg-sky-500 text-white rounded transition cursor-pointer"
                      >
                        {isSaved ? (
                          <>
                            <Check size={12} className="text-emerald-300" />
                            <span>Saved!</span>
                          </>
                        ) : (
                          <span>Save Prompt</span>
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Dynamic Placeholders chips */}
                  <div className="p-2.5 rounded-lg border border-[#2c3038] bg-[#16181d] space-y-1.5">
                    <span className="text-[11px] font-medium text-slate-300 block">
                      Dynamic Placeholders (Click to insert):
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {tabMeta.placeholders.map((ph) => (
                        <button
                          key={ph.tag}
                          type="button"
                          onClick={() => insertPromptPlaceholder(ph.tag)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 bg-[#1e2127] hover:bg-[#2a2f38] border border-[#2c3038] hover:border-sky-500/50 rounded text-[11px] font-mono text-sky-300 transition cursor-pointer"
                          title={`Insert ${ph.desc}`}
                        >
                          <span>{ph.tag}</span>
                          <span className="text-[10px] text-slate-500 font-sans">({ph.desc})</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Prompt Editor */}
                  <div className="relative">
                    <textarea
                      value={currentDraft}
                      onChange={(e) =>
                        setPromptDrafts((prev) => ({
                          ...prev,
                          [activePromptKey]: e.target.value,
                        }))
                      }
                      rows={14}
                      spellCheck={false}
                      placeholder={`Enter custom ${tabMeta.title} template...`}
                      className="w-full bg-[#16181d] border border-[#2c3038] rounded-lg p-3 text-xs font-mono text-slate-200 placeholder-slate-500 focus:outline-none focus:border-sky-500 leading-relaxed resize-y min-h-[260px]"
                    />
                  </div>

                  {/* Reset All Utility */}
                  <div className="flex items-center justify-between pt-1 border-t border-[#22252c] text-[11px] text-slate-500">
                    <span>
                      {currentDraft.length} chars • {currentDraft.split('\n').length} lines
                    </span>
                    <button
                      type="button"
                      onClick={handleResetAllPrompts}
                      className="flex items-center gap-1 text-slate-400 hover:text-rose-400 transition cursor-pointer"
                      title="Reset all prompts back to factory defaults"
                    >
                      <RotateCcw size={11} />
                      <span>{resetAllMessage ? 'All Reset to Default!' : 'Reset All Prompts to Default'}</span>
                    </button>
                  </div>
                </div>
              )
            })()}
          </div>
        )}

        {/* Tab 5: Agent Skills */}
        {activeTab === 'skills' && (
          <div className="p-4 space-y-3.5 max-h-[68vh] overflow-y-auto">
            {/* Skills Toolbar */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-2 border-b border-[#2c3038]">
              <div className="relative flex-1 min-w-[200px]">
                <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  value={skillsSearch}
                  onChange={(e) => setSkillsSearch(e.target.value)}
                  placeholder="Search skills by name or description..."
                  className="w-full bg-[#16181d] border border-[#2c3038] rounded-md pl-8 pr-3 py-1.5 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-sky-500"
                />
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => handleToggleAllSkills(true)}
                  className="px-2.5 py-1.5 rounded bg-[#16181d] hover:bg-emerald-950/40 text-emerald-400 border border-[#2c3038] hover:border-emerald-800/60 text-xs font-medium transition cursor-pointer"
                  title="Enable all skills in catalog"
                >
                  <span>Enable All</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleToggleAllSkills(false)}
                  className="px-2.5 py-1.5 rounded bg-[#16181d] hover:bg-rose-950/40 text-rose-400 border border-[#2c3038] hover:border-rose-800/60 text-xs font-medium transition cursor-pointer"
                  title="Disable all skills in catalog"
                >
                  <span>Disable All</span>
                </button>

                <button
                  type="button"
                  onClick={() => loadSkills(activeSession?.workspacePath)}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded bg-[#16181d] hover:bg-[#2a2f38] text-slate-300 border border-[#2c3038] text-xs font-medium transition cursor-pointer"
                  title="Refresh skills catalog"
                >
                  <RefreshCw size={12} />
                  <span>Refresh</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleOpenSkillsFolder('app-global')}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded bg-[#16181d] hover:bg-[#2a2f38] text-slate-300 border border-[#2c3038] text-xs font-medium transition cursor-pointer"
                  title="Open skills folder in system file explorer"
                >
                  <Folder size={12} className="text-amber-400" />
                  <span>Open Folder</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setInstallError(null)
                    setIsInstallModalOpen(true)
                  }}
                  className="flex items-center gap-1 px-3 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium transition cursor-pointer"
                >
                  <Plus size={13} />
                  <span>Install Skill</span>
                </button>
              </div>
            </div>

            {/* Scope Filter Chips */}
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] text-slate-500 mr-1 font-medium">Scope:</span>
              {(['all', 'workspace', 'claude-global', 'app-global', 'claude-plugin'] as const).map((scope) => {
                const count = scope === 'all' ? skills.length : skills.filter((s) => s.scope === scope).length
                const isSelected = skillsScopeFilter === scope
                const scopeLabels: Record<string, string> = {
                  'all': 'All',
                  'workspace': 'Workspace',
                  'claude-global': 'Claude Global',
                  'app-global': 'ABPPAgent Global',
                  'claude-plugin': 'Plugins',
                }
                return (
                  <button
                    key={scope}
                    type="button"
                    onClick={() => setSkillsScopeFilter(scope)}
                    className={`px-2.5 py-1 rounded text-[11px] font-medium border transition cursor-pointer flex items-center gap-1.5 ${
                      isSelected
                        ? 'bg-sky-950/60 border-sky-500/80 text-sky-200'
                        : 'bg-[#16181d] border-[#2c3038] text-slate-400 hover:text-slate-200 hover:border-slate-600'
                    }`}
                  >
                    <span>{scopeLabels[scope]}</span>
                    <span className="px-1 py-0.2 bg-[#2c3038] text-[10px] rounded-full text-slate-300">
                      {count}
                    </span>
                  </button>
                )
              })}
            </div>

            {/* Skills List */}
            <div className="space-y-2 mt-2">
              {filteredSkills.length === 0 ? (
                <div className="p-8 text-center border border-dashed border-[#2c3038] rounded-lg">
                  <BookOpen size={28} className="mx-auto text-slate-600 mb-2" />
                  <p className="text-xs font-medium text-slate-300">No skills found</p>
                  <p className="text-[11px] text-slate-500 mt-1 max-w-sm mx-auto">
                    {skillsSearch || skillsScopeFilter !== 'all'
                      ? 'No skills match your search or scope filter.'
                      : 'Add skills using "Install Skill" or place them in ~/.claude/skills or .claude/skills.'}
                  </p>
                </div>
              ) : (
                filteredSkills.map((skill) => (
                  <div
                    key={skill.id}
                    className={`p-3 rounded-lg border transition ${
                      skill.enabled
                        ? 'bg-[#16181d] border-[#2c3038] hover:border-slate-600'
                        : 'bg-[#14151a] border-[#252830] opacity-60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-mono font-semibold text-slate-200">
                          /{skill.name}
                        </span>
                        {/* Scope Badge */}
                        {skill.scope === 'workspace' && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-950/60 border border-emerald-800/50 text-emerald-300">
                            Workspace
                          </span>
                        )}
                        {skill.scope === 'claude-global' && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-purple-950/60 border border-purple-800/50 text-purple-300">
                            Claude Global
                          </span>
                        )}
                        {skill.scope === 'app-global' && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-sky-950/60 border border-sky-800/50 text-sky-300">
                            ABPPAgent Global
                          </span>
                        )}
                        {skill.scope === 'claude-plugin' && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-950/60 border border-amber-800/50 text-amber-300">
                            Plugin
                          </span>
                        )}
                        {skill.hasScripts && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-slate-800/70 border border-slate-700/60 text-slate-300">
                            scripts/
                          </span>
                        )}
                      </div>

                      {/* Actions */}
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handlePreviewSkill(skill)}
                          className="flex items-center gap-1 px-2 py-1 rounded bg-[#1e2127] hover:bg-[#2a2f38] border border-[#2c3038] text-[11px] text-slate-300 hover:text-slate-100 transition cursor-pointer"
                          title="Preview SKILL.md instructions"
                        >
                          <Eye size={12} />
                          <span>View</span>
                        </button>

                        {(skill.scope === 'app-global' || skill.scope === 'workspace') && (
                          <button
                            type="button"
                            onClick={() => handleDeleteSkill(skill)}
                            className="p-1 rounded bg-[#1e2127] hover:bg-rose-950/50 border border-[#2c3038] hover:border-rose-800/50 text-slate-400 hover:text-rose-400 transition cursor-pointer"
                            title="Delete skill"
                          >
                            <Trash2 size={12} />
                          </button>
                        )}

                        {/* Toggle switch */}
                        <button
                          type="button"
                          onClick={() => handleToggleSkill(skill.id, skill.enabled)}
                          className={`w-8 h-4.5 flex items-center rounded-full p-0.5 transition-colors cursor-pointer ${
                            skill.enabled ? 'bg-sky-600' : 'bg-[#2c3038]'
                          }`}
                          title={skill.enabled ? 'Enabled in agent catalog' : 'Disabled (ignored by agent)'}
                        >
                          <div
                            className={`bg-white w-3.5 h-3.5 rounded-full shadow-md transform transition-transform duration-200 ease-in-out ${
                              skill.enabled ? 'translate-x-3.5' : 'translate-x-0'
                            }`}
                          />
                        </button>
                      </div>
                    </div>

                    <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                      {skill.description || 'No description provided.'}
                    </p>

                    <div className="mt-2 text-[10px] text-slate-500 font-mono truncate" title={skill.path}>
                      {skill.path}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* Skill Preview Modal */}
        {selectedSkillPreview && (
          <div className="fixed inset-0 z-60 bg-black/70 flex items-center justify-center p-4">
            <div className="w-full max-w-2xl max-h-[80vh] bg-[#1a1d24] border border-[#2c3038] rounded-lg shadow-2xl flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
              <div className="flex items-center justify-between px-4 py-3 border-b border-[#2c3038] bg-[#14161b]">
                <div className="flex items-center gap-2">
                  <BookOpen size={15} className="text-sky-400" />
                  <span className="text-xs font-semibold text-slate-100">
                    /{selectedSkillPreview.name}
                  </span>
                  <span className="text-[10px] text-slate-500 font-mono truncate max-w-sm">
                    {selectedSkillPreview.path}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedSkillPreview(null)}
                  className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-[#2a2f38] transition cursor-pointer"
                >
                  <X size={15} />
                </button>
              </div>
              <div className="p-4 flex-1 overflow-y-auto">
                {isLoadingPreview ? (
                  <div className="py-12 text-center text-xs text-slate-400">Loading skill content...</div>
                ) : (
                  <pre className="text-xs font-mono text-slate-200 whitespace-pre-wrap leading-relaxed bg-[#14161b] p-3 rounded-lg border border-[#252830]">
                    {previewContent}
                  </pre>
                )}
              </div>
              <div className="flex items-center justify-end px-4 py-2 border-t border-[#2c3038] bg-[#14161b]">
                <button
                  type="button"
                  onClick={() => setSelectedSkillPreview(null)}
                  className="px-3 py-1 bg-[#2c3038] hover:bg-[#3a3f4a] text-slate-200 rounded text-xs font-medium transition cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Install Skill Modal */}
        {isInstallModalOpen && (
          <div className="fixed inset-0 z-60 bg-black/70 flex items-center justify-center p-4">
            <div className="w-full max-w-lg bg-[#1a1d24] border border-[#2c3038] rounded-lg shadow-2xl flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
              <div className="flex items-center justify-between px-4 py-3 border-b border-[#2c3038] bg-[#14161b]">
                <div className="flex items-center gap-2">
                  <Plus size={15} className="text-sky-400" />
                  <span className="text-xs font-semibold text-slate-100">Install Agent Skill</span>
                </div>
                <button
                  type="button"
                  onClick={() => setIsInstallModalOpen(false)}
                  className="p-1 rounded text-slate-400 hover:text-slate-100 hover:bg-[#2a2f38] transition cursor-pointer"
                >
                  <X size={15} />
                </button>
              </div>

              <div className="p-4 space-y-4">
                {/* Source Type Selector */}
                <div className="flex border border-[#2c3038] rounded-lg p-0.5 bg-[#14161b]">
                  <button
                    type="button"
                    onClick={() => setInstallSourceType('git')}
                    className={`flex-1 py-1.5 text-xs font-medium rounded transition cursor-pointer ${
                      installSourceType === 'git'
                        ? 'bg-sky-600 text-white shadow-sm'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Git Clone
                  </button>
                  <button
                    type="button"
                    onClick={() => setInstallSourceType('local')}
                    className={`flex-1 py-1.5 text-xs font-medium rounded transition cursor-pointer ${
                      installSourceType === 'local'
                        ? 'bg-sky-600 text-white shadow-sm'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Local Folder
                  </button>
                  <button
                    type="button"
                    onClick={() => setInstallSourceType('create')}
                    className={`flex-1 py-1.5 text-xs font-medium rounded transition cursor-pointer ${
                      installSourceType === 'create'
                        ? 'bg-sky-600 text-white shadow-sm'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Create Blank
                  </button>
                </div>

                {/* Git Form */}
                {installSourceType === 'git' && (
                  <div className="space-y-3">
                    <div>
                      <label className="text-[11px] font-medium text-slate-400 block mb-1">
                        Git Repository URL
                      </label>
                      <input
                        type="text"
                        value={installGitUrl}
                        onChange={(e) => setInstallGitUrl(e.target.value)}
                        placeholder="https://github.com/user/my-claude-skill.git"
                        className="w-full bg-[#14161b] border border-[#2c3038] rounded-lg px-3 py-2 text-xs font-mono text-slate-200 placeholder-slate-500 focus:outline-none focus:border-sky-500"
                      />
                      <p className="text-[10px] text-slate-500 mt-1">
                        Shallow clones repository directly into target skills folder.
                      </p>
                    </div>
                  </div>
                )}

                {/* Local Folder Form */}
                {installSourceType === 'local' && (
                  <div className="space-y-3">
                    <div>
                      <label className="text-[11px] font-medium text-slate-400 block mb-1">
                        Local Skill Directory or SKILL.md Path
                      </label>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={installLocalPath}
                          onChange={(e) => setInstallLocalPath(e.target.value)}
                          placeholder="/path/to/skill-folder or SKILL.md"
                          className="flex-1 bg-[#14161b] border border-[#2c3038] rounded-lg px-3 py-2 text-xs font-mono text-slate-200 placeholder-slate-500 focus:outline-none focus:border-sky-500"
                        />
                        <button
                          type="button"
                          onClick={handlePickLocalDir}
                          className="px-3 py-2 bg-[#2c3038] hover:bg-[#3a3f4a] text-slate-200 rounded-lg text-xs font-medium transition cursor-pointer flex items-center gap-1.5 shrink-0"
                        >
                          <Folder size={13} className="text-amber-400" />
                          <span>Browse...</span>
                        </button>
                      </div>
                      <p className="text-[10px] text-slate-500 mt-1">
                        Copies skill folder or imports SKILL.md file into target folder.
                      </p>
                    </div>
                  </div>
                )}

                {/* Create Blank Form */}
                {installSourceType === 'create' && (
                  <div className="space-y-3">
                    <div>
                      <label className="text-[11px] font-medium text-slate-400 block mb-1">Skill Name</label>
                      <input
                        type="text"
                        value={installName}
                        onChange={(e) => setInstallName(e.target.value)}
                        placeholder="e.g. unit-test-helper"
                        className="w-full bg-[#14161b] border border-[#2c3038] rounded-lg px-3 py-2 text-xs font-mono text-slate-200 placeholder-slate-500 focus:outline-none focus:border-sky-500"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-slate-400 block mb-1">Description</label>
                      <textarea
                        value={installDescription}
                        onChange={(e) => setInstallDescription(e.target.value)}
                        rows={2}
                        placeholder="Briefly describe when and how the agent should use this skill..."
                        className="w-full bg-[#14161b] border border-[#2c3038] rounded-lg px-3 py-2 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-sky-500"
                      />
                    </div>
                  </div>
                )}

                {/* Target Scope Selection */}
                <div>
                  <label className="text-[11px] font-medium text-slate-400 block mb-1">Target Scope</label>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setInstallScope('app-global')}
                      className={`flex-1 p-2.5 rounded-lg border text-left transition cursor-pointer ${
                        installScope === 'app-global'
                          ? 'border-sky-500 bg-sky-950/40 text-slate-200'
                          : 'border-[#2c3038] bg-[#14161b] text-slate-400 hover:border-slate-600'
                      }`}
                    >
                      <div className="text-xs font-semibold">ABPPAgent Global</div>
                      <div className="text-[10px] text-slate-500 mt-0.5">Available across all workspaces</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setInstallScope('workspace')}
                      className={`flex-1 p-2.5 rounded-lg border text-left transition cursor-pointer ${
                        installScope === 'workspace'
                          ? 'border-sky-500 bg-sky-950/40 text-slate-200'
                          : 'border-[#2c3038] bg-[#14161b] text-slate-400 hover:border-slate-600'
                      }`}
                    >
                      <div className="text-xs font-semibold">Workspace Only</div>
                      <div className="text-[10px] text-slate-500 mt-0.5">Saved to .claude/skills in project</div>
                    </button>
                  </div>
                </div>

                {/* Error message */}
                {installError && (
                  <div className="flex items-center gap-1.5 p-2.5 rounded bg-rose-950/60 border border-rose-800/60 text-rose-300 text-xs">
                    <AlertTriangle size={13} className="shrink-0" />
                    <span>{installError}</span>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-[#2c3038] bg-[#14161b]">
                <button
                  type="button"
                  onClick={() => setIsInstallModalOpen(false)}
                  className="px-3 py-1.5 bg-[#2c3038] hover:bg-[#3a3f4a] text-slate-200 rounded text-xs font-medium transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleExecuteInstall}
                  disabled={isInstalling}
                  className="px-3 py-1.5 bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white rounded text-xs font-medium transition cursor-pointer flex items-center gap-1.5"
                >
                  {isInstalling ? (
                    <>
                      <RefreshCw size={12} className="animate-spin" />
                      <span>Installing...</span>
                    </>
                  ) : (
                    <>
                      <Check size={13} />
                      <span>{installSourceType === 'create' ? 'Create Skill' : 'Install Skill'}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Tab: Coordinates */}
        {activeTab === 'coords' && (
          <CoordsTab targets={targets.map((t) => ({ id: t.id, label: t.label }))} />
        )}

        {/* Footer */}
        <div className="flex items-center justify-between px-4 py-2.5 border-t border-[#2c3038] bg-[#16181d] text-xs">
          <span className="text-[11px] text-slate-500">Settings save automatically to active session</span>
          <button
            onClick={closeModal}
            className="px-3 py-1 bg-sky-600 hover:bg-sky-500 text-white rounded text-xs font-medium transition cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  )
}
