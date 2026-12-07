import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NotificationService } from '../../src/main/services/notification/notification-service'
import { SessionRepository } from '../../src/main/services/db/repository'
import { IPC_CHANNELS } from '../../src/shared/ipc-channels'

describe('NotificationService', () => {
  beforeEach(() => {
    NotificationService._resetForTest()
    vi.restoreAllMocks()
  })

  it('triggers an intervention and stores in active interventions', () => {
    const broadcastMock = vi.fn()
    NotificationService.setBroadcast(broadcastMock)

    const result = NotificationService.triggerIntervention({
      targetId: 'deepseek',
      type: 'continue_needed',
      title: 'DeepSeek Generation Paused',
      message: 'DeepSeek stopped and is waiting for continuation.',
    })

    expect(result).not.toBeNull()
    expect(result?.targetId).toBe('deepseek')
    expect(result?.type).toBe('continue_needed')
    expect(NotificationService.getActiveInterventions()).toHaveLength(1)
    expect(NotificationService.getActiveInterventions()[0].id).toBe(result?.id)

    expect(broadcastMock).toHaveBeenCalledWith(
      IPC_CHANNELS.EVENT_INTERVENTION_NEEDED,
      expect.objectContaining({
        targetId: 'deepseek',
        type: 'continue_needed',
      })
    )
  })

  it('debounces duplicate intervention triggers within 15 seconds', () => {
    const broadcastMock = vi.fn()
    NotificationService.setBroadcast(broadcastMock)

    const first = NotificationService.triggerIntervention({
      targetId: 'deepseek',
      type: 'server_busy',
      title: 'DeepSeek Server Busy',
      message: 'Server is overloaded.',
    })
    expect(first).not.toBeNull()

    // Second immediate call with identical targetId + type should be debounced
    const second = NotificationService.triggerIntervention({
      targetId: 'deepseek',
      type: 'server_busy',
      title: 'DeepSeek Server Busy',
      message: 'Server is overloaded.',
    })
    expect(second).toBeNull()
    expect(NotificationService.getActiveInterventions()).toHaveLength(1)
  })

  it('dismisses active intervention by id', () => {
    const item = NotificationService.triggerIntervention({
      targetId: 'qwen',
      type: 'continue_needed',
      title: 'Qwen Paused',
      message: 'Click Continue in Qwen.',
    })
    expect(item).not.toBeNull()
    expect(NotificationService.getActiveInterventions()).toHaveLength(1)

    const dismissed = NotificationService.dismissIntervention(item!.id)
    expect(dismissed).toBe(true)
    expect(NotificationService.getActiveInterventions()).toHaveLength(0)

    // Second dismiss returns false
    expect(NotificationService.dismissIntervention(item!.id)).toBe(false)
  })

  it('records timeline item when sessionId is provided', () => {
    const broadcastMock = vi.fn()
    NotificationService.setBroadcast(broadcastMock)
    const saveTimelineSpy = vi.spyOn(SessionRepository, 'saveTimelineItem').mockImplementation(() => {})

    const item = NotificationService.triggerIntervention({
      targetId: 'deepseek',
      type: 'server_busy',
      title: 'DeepSeek Server Busy',
      message: 'Server is busy. Please try again later.',
      sessionId: 'sess_test_123',
    })

    expect(item).not.toBeNull()
    expect(saveTimelineSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess_test_123',
        role: 'assistant',
        content: expect.stringContaining('DeepSeek Server Busy'),
      })
    )
    expect(broadcastMock).toHaveBeenCalledWith(
      IPC_CHANNELS.EVENT_TIMELINE_UPDATE,
      expect.objectContaining({
        sessionId: 'sess_test_123',
      })
    )
  })
})
