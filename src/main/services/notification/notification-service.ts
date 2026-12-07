import { BrowserWindow, Notification } from 'electron'
import { IPC_CHANNELS } from '@shared/ipc-channels'
import type { InterventionRequest, InterventionType, TimelineItem, WebChatTargetId } from '@shared/types'
import { SessionRepository } from '../db/repository'

export interface TriggerInterventionParams {
  targetId: WebChatTargetId
  type: InterventionType
  title: string
  message: string
  sessionId?: string
}

export class NotificationService {
  private static activeInterventions = new Map<string, InterventionRequest>()
  private static lastTriggerTimes = new Map<string, number>()
  private static broadcastFn?: (channel: string, payload: any) => void
  private static DEBOUNCE_MS = 15000

  static setBroadcast(fn: (channel: string, payload: any) => void): void {
    this.broadcastFn = fn
  }

  static triggerIntervention(params: TriggerInterventionParams): InterventionRequest | null {
    const key = `${params.targetId}:${params.type}`
    const now = Date.now()
    const lastTime = this.lastTriggerTimes.get(key) || 0

    if (now - lastTime < this.DEBOUNCE_MS) {
      return null
    }
    this.lastTriggerTimes.set(key, now)

    const id = `interv_${now}_${Math.random().toString(36).slice(2, 7)}`
    const request: InterventionRequest = {
      id,
      targetId: params.targetId,
      type: params.type,
      title: params.title,
      message: params.message,
      timestamp: now,
      sessionId: params.sessionId,
    }

    this.activeInterventions.set(id, request)

    // 1. Electron Desktop OS Notification
    try {
      if (typeof Notification !== 'undefined' && Notification.isSupported && Notification.isSupported()) {
        const notif = new Notification({
          title: request.title,
          body: request.message,
          silent: false,
        })
        notif.on('click', async () => {
          try {
            const { openWebChat } = await import('../web-chat/web-chat-service')
            await openWebChat(request.targetId)
          } catch {}

          try {
            const allWins = BrowserWindow.getAllWindows()
            for (const win of allWins) {
              if (!win.isDestroyed()) {
                if (win.isMinimized()) win.restore()
                win.focus()
                break
              }
            }
          } catch {}
        })
        notif.show()
      }
    } catch (err) {
      console.warn('[NotificationService] Desktop notification error:', err)
    }

    // 2. Broadcast to renderer
    this.broadcastFn?.(IPC_CHANNELS.EVENT_INTERVENTION_NEEDED, request)

    // 3. Record in Session Timeline if sessionId provided
    if (request.sessionId) {
      const item: TimelineItem = {
        id: `msg_${now}_interv`,
        sessionId: request.sessionId,
        role: 'assistant',
        content: `⚠️ **[Intervention Needed] ${request.title}**\n\n${request.message}`,
        timestamp: now,
      }
      try {
        SessionRepository.saveTimelineItem(item)
        this.broadcastFn?.(IPC_CHANNELS.EVENT_TIMELINE_UPDATE, item)
      } catch (err) {
        console.warn('[NotificationService] Failed to record timeline item:', err)
      }
    }

    return request
  }

  static dismissIntervention(id: string): boolean {
    return this.activeInterventions.delete(id)
  }

  static getActiveInterventions(): InterventionRequest[] {
    return Array.from(this.activeInterventions.values())
  }

  static _resetForTest(): void {
    this.activeInterventions.clear()
    this.lastTriggerTimes.clear()
  }
}
