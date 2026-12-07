import { create } from 'zustand'
import type { InterventionRequest } from '@shared/types'
import { playCue } from '../lib/sound'

interface InterventionStore {
  interventions: InterventionRequest[]
  init: () => () => void
  addIntervention: (req: InterventionRequest) => void
  dismissIntervention: (id: string) => Promise<void>
  clearAll: () => void
}

export const useInterventionStore = create<InterventionStore>((set, get) => ({
  interventions: [],

  init: () => {
    if (!window.agentApi?.onInterventionNeeded) return () => {}

    const unsub = window.agentApi.onInterventionNeeded((req: InterventionRequest) => {
      get().addIntervention(req)
    })

    return unsub
  },

  addIntervention: (req: InterventionRequest) => {
    playCue('ask')
    set((state) => {
      // Deduplicate: replace previous intervention with same targetId + type, or add new
      const filtered = state.interventions.filter(
        (i) => i.id !== req.id && !(i.targetId === req.targetId && i.type === req.type)
      )
      return { interventions: [req, ...filtered] }
    })
  },

  dismissIntervention: async (id: string) => {
    set((state) => ({
      interventions: state.interventions.filter((i) => i.id !== id),
    }))
    try {
      await window.agentApi?.dismissIntervention(id)
    } catch (err) {
      console.warn('Failed to dismiss intervention via IPC:', err)
    }
  },

  clearAll: () => set({ interventions: [] }),
}))
