import React, { useEffect, useState } from 'react'
import { MousePointerClick, Trash2 } from 'lucide-react'
import type { WebChatTargetId, ClickRole, ClickTargetMap } from '@shared/types'

interface CoordsTabProps {
  targets: { id: WebChatTargetId; label: string }[]
}

const ROLES: { role: ClickRole; label: string }[] = [
  { role: 'input', label: 'Input box' },
  { role: 'send', label: 'Send button' },
  { role: 'copy', label: 'Copy button' },
  { role: 'stop', label: 'Stop button' },
  { role: 'continue', label: 'Continue button' },
]

export const CoordsTab: React.FC<CoordsTabProps> = ({ targets }) => {
  const [map, setMap] = useState<ClickTargetMap>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)

  const load = async () => {
    if (!window.agentApi?.getClickTargets) return
    const results: ClickTargetMap = {}
    for (const t of targets) {
      results[t.id] = await window.agentApi.getClickTargets(t.id)
    }
    setMap(results)
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const pick = async (targetId: WebChatTargetId, role: ClickRole) => {
    if (!window.agentApi?.pickClickTarget) return
    const key = `${targetId}:${role}`
    setBusy(key)
    setStatus(`Window opened for ${targetId}. Click the ${role} position in the chat window…`)
    try {
      const picked = await window.agentApi.pickClickTarget(targetId, role)
      if (picked) {
        setMap((prev) => ({ ...prev, [targetId]: { ...(prev[targetId] ?? {}), [role]: picked } }))
        setStatus(`Saved ${targetId} ${role} at (${picked.x}, ${picked.y}).`)
      } else {
        setStatus(`No position captured for ${targetId} ${role}.`)
      }
    } finally {
      setBusy(null)
    }
  }

  const clear = async (targetId: WebChatTargetId, role: ClickRole) => {
    if (!window.agentApi?.clearClickTarget) return
    await window.agentApi.clearClickTarget(targetId, role)
    setMap((prev) => {
      const next = { ...prev, [targetId]: { ...(prev[targetId] ?? {}) } }
      delete next[targetId]![role]
      return next
    })
  }

  return (
    <div className="flex-1 overflow-y-auto p-5 space-y-5">
      <div className="text-xs text-slate-400 leading-relaxed border border-[#2c3038] rounded-md bg-[#16181d] p-3">
        Save the on-screen positions the agent should click for each provider. When
        <span className="text-slate-200"> Input box</span> and
        <span className="text-slate-200"> Send button</span> are both saved, that provider is
        driven entirely by coordinates (no CSS selectors). Click <span className="text-sky-400">Pick</span> to open
        the chat window, then click the exact spot.
      </div>

      {status && (
        <div className="text-xs text-sky-300 bg-sky-950/30 border border-sky-800/50 rounded-md px-3 py-2">
          {status}
        </div>
      )}

      {targets.map((target) => (
        <div key={target.id} className="border border-[#2c3038] rounded-md overflow-hidden">
          <div className="bg-[#16181d] px-3 py-2 text-xs font-semibold text-slate-200 border-b border-[#2c3038]">
            {target.label}
          </div>
          <div className="divide-y divide-[#23272e]">
            {ROLES.map(({ role, label }) => {
              const saved = map[target.id]?.[role]
              const key = `${target.id}:${role}`
              return (
                <div key={role} className="flex items-center justify-between px-3 py-2 text-xs">
                  <span className="text-slate-300 w-28">{label}</span>
                  <span className="flex-1 text-slate-500 font-mono">
                    {saved ? `(${saved.x}, ${saved.y})` : '— not set —'}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => pick(target.id, role)}
                      disabled={busy === key}
                      className="flex items-center gap-1 px-2 py-1 rounded border border-[#2c3038] bg-[#1e222a] text-slate-200 hover:bg-[#262b33] disabled:opacity-50 transition cursor-pointer"
                    >
                      <MousePointerClick size={12} className="text-sky-400" />
                      <span>{busy === key ? 'Picking…' : 'Pick'}</span>
                    </button>
                    <button
                      onClick={() => clear(target.id, role)}
                      disabled={!saved}
                      className="flex items-center gap-1 px-2 py-1 rounded border border-[#2c3038] bg-[#1e222a] text-slate-400 hover:text-rose-300 hover:bg-[#262b33] disabled:opacity-30 transition cursor-pointer"
                      title="Clear this coordinate"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}
