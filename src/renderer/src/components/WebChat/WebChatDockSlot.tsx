import React, { useEffect, useRef } from 'react'
import { Globe } from 'lucide-react'
import type { WebChatTargetId } from '@shared/types'

interface WebChatDockSlotProps {
  visible: boolean
  targetId: WebChatTargetId | null
}

export const WebChatDockSlot: React.FC<WebChatDockSlotProps> = ({ visible, targetId }) => {
  const slotRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const api = window.agentApi?.syncWebChatDock
    if (!api) return

    const pushBounds = () => {
      const el = slotRef.current
      if (!visible || !targetId || !el) {
        void api({ visible: false, targetId })
        return
      }
      const rect = el.getBoundingClientRect()
      void api({
        visible: rect.width > 40 && rect.height > 40,
        targetId,
        bounds: {
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height,
        },
      })
    }

    pushBounds()
    const raf = requestAnimationFrame(pushBounds)
    const observer = new ResizeObserver(pushBounds)
    if (slotRef.current) observer.observe(slotRef.current)
    window.addEventListener('resize', pushBounds)

    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
      window.removeEventListener('resize', pushBounds)
      void api({ visible: false, targetId })
    }
  }, [visible, targetId])

  return (
    <div
      ref={slotRef}
      className="flex-1 w-full h-full bg-[#16181d] flex flex-col items-center justify-center text-slate-500 text-xs select-none"
    >
      <Globe size={20} className="mb-2 text-slate-600" />
      <span>{targetId ? `Loading ${targetId.toUpperCase()}...` : 'Select a session or provider'}</span>
    </div>
  )
}
