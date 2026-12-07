import React, { useEffect } from 'react'
import { AlertTriangle, ExternalLink, X, Download } from 'lucide-react'
import { useInterventionStore } from '../../stores/intervention-store'
import { useSessionStore } from '../../stores/session-store'
import type { InterventionRequest } from '@shared/types'

export const InterventionBanner: React.FC = () => {
  const { interventions, init, dismissIntervention } = useInterventionStore()
  const scrapeAndContinue = useSessionStore((s) => s.scrapeAndContinue)

  useEffect(() => {
    const unsub = init()
    return () => unsub()
  }, [])

  if (interventions.length === 0) return null

  const handleOpenWindow = async (targetId: InterventionRequest['targetId']) => {
    try {
      await window.agentApi?.openTargetWindow(targetId)
    } catch (err) {
      console.error('Failed to open web chat target:', err)
    }
  }

  return (
    <div className="flex flex-col gap-2 p-2.5 bg-[#14161b] border-b border-[#2c3038] select-none">
      {interventions.map((item) => {
        const isServerBusy = item.type === 'server_busy'
        const borderClass = isServerBusy
          ? 'border-rose-800/60 bg-rose-950/40 text-rose-200'
          : 'border-amber-800/60 bg-amber-950/40 text-amber-200'
        const badgeClass = isServerBusy
          ? 'bg-rose-900/60 text-rose-300 border border-rose-700/60'
          : 'bg-amber-900/60 text-amber-300 border border-amber-700/60'

        return (
          <div
            key={item.id}
            className={`flex items-center justify-between gap-3 px-3 py-2 rounded border text-xs shadow-sm transition-all ${borderClass}`}
          >
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <AlertTriangle size={15} className={`shrink-0 ${isServerBusy ? 'text-rose-400' : 'text-amber-400'}`} />
              <div className="flex flex-col min-w-0">
                <div className="flex items-center gap-2">
                  <span className={`px-1.5 py-0.2 rounded text-[10px] font-semibold uppercase tracking-wider ${badgeClass}`}>
                    {item.targetId}
                  </span>
                  <span className="font-semibold text-slate-100 truncate">{item.title}</span>
                </div>
                <p className="text-[11px] text-slate-300 mt-0.5 truncate leading-relaxed">
                  {item.message}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={() => handleOpenWindow(item.targetId)}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#1e222a] hover:bg-[#282d38] text-slate-200 hover:text-white border border-[#3b4252] transition cursor-pointer text-xs font-medium"
                title={`Open ${item.targetId} web chat window`}
              >
                <ExternalLink size={12} className="text-sky-400" />
                <span>Open {item.targetId.toUpperCase()}</span>
              </button>

              <button
                onClick={async () => {
                  await scrapeAndContinue()
                  dismissIntervention(item.id)
                }}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#1e222a] hover:bg-[#282d38] text-slate-200 hover:text-white border border-[#3b4252] transition cursor-pointer text-xs font-medium"
                title="Scrape the latest response and resume the agent loop"
              >
                <Download size={12} className="text-emerald-400" />
                <span>Scrape &amp; Continue</span>
              </button>

              <button
                onClick={() => dismissIntervention(item.id)}
                className="p-1 rounded text-slate-400 hover:text-slate-200 hover:bg-black/20 transition cursor-pointer"
                title="Dismiss Notification"
              >
                <X size={14} />
              </button>
            </div>
          </div>
        )
      })}
    </div>
  )
}
