import { create } from 'zustand'
import type { CustomToolsConfig, AgentSkill } from '@shared/types'
import { DEFAULT_CUSTOM_TOOLS_CONFIG } from '@shared/types'

export type ToolsModalTab = 'tools' | 'delays' | 'suggest' | 'prompt' | 'skills' | 'coords'

interface ToolsStore {
  isOpen: boolean
  activeTab: ToolsModalTab
  config: CustomToolsConfig
  loading: boolean
  skills: AgentSkill[]
  isLoadingSkills: boolean
  openModal: (tab?: ToolsModalTab | unknown) => void
  closeModal: () => void
  setActiveTab: (tab: ToolsModalTab) => void
  loadConfig: (sessionId: string) => Promise<void>
  toggleTool: (sessionId: string, toolKey: keyof CustomToolsConfig) => Promise<void>
  setConfig: (sessionId: string, newConfig: CustomToolsConfig) => Promise<void>
  loadSkills: (workspacePath?: string) => Promise<void>
  setSkills: (skills: AgentSkill[]) => void
}

export const useToolsStore = create<ToolsStore>((set, get) => ({
  isOpen: false,
  activeTab: 'tools',
  config: { ...DEFAULT_CUSTOM_TOOLS_CONFIG },
  loading: false,
  skills: [],
  isLoadingSkills: false,

  openModal: (tab?: ToolsModalTab | unknown) =>
    set({
      isOpen: true,
      ...(typeof tab === 'string' ? { activeTab: tab as ToolsModalTab } : {}),
    }),
  closeModal: () => set({ isOpen: false }),
  setActiveTab: (tab: ToolsModalTab) => set({ activeTab: tab }),

  loadConfig: async (sessionId: string) => {
    if (!sessionId || !window.agentApi) return
    set({ loading: true })
    try {
      const cfg = await window.agentApi.getCustomTools(sessionId)
      set({ config: cfg, loading: false })
    } catch {
      set({ loading: false })
    }
  },

  toggleTool: async (sessionId: string, toolKey: keyof CustomToolsConfig) => {
    const current = get().config
    const updated = { ...current, [toolKey]: !current[toolKey] }
    set({ config: updated })
    if (sessionId && window.agentApi) {
      await window.agentApi.updateCustomTools(sessionId, updated)
    }
  },

  setConfig: async (sessionId: string, newConfig: CustomToolsConfig) => {
    set({ config: newConfig })
    if (sessionId && window.agentApi) {
      await window.agentApi.updateCustomTools(sessionId, newConfig)
    }
  },

  setSkills: (skills: AgentSkill[]) => set({ skills }),

  loadSkills: async (workspacePath?: string) => {
    if (!window.agentApi?.getSkills) return
    set({ isLoadingSkills: true })
    try {
      const list = await window.agentApi.getSkills(workspacePath)
      set({ skills: list, isLoadingSkills: false })
    } catch {
      set({ isLoadingSkills: false })
    }
  },
}))
