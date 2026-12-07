import type {
  WebChatResponsePushedPayload,
  WebChatStatus,
  WebChatTargetId,
} from "@shared/types";
import {
  getWebChatProfile,
  WEB_CHAT_PROFILES,
  type WebChatProfile,
} from "./profiles";
import {
  getAllWindows,
  getWindowCount,
  getWindowTarget,
  deleteWindow,
  onWindowClosed,
  onWindowLoaded,
} from "./window-manager";
import { NotificationService } from "../notification/notification-service";

export const IDLE_CONFIRMATION_THRESHOLD = 2; // Require 2 consecutive 'idle' polls (at 1000ms = 2s) to transition to idle
export const STATUS_POLL_INTERVAL_MS = 1000;

const statuses = new Map<WebChatTargetId, WebChatStatus>();
const generationObserved = new Map<WebChatTargetId, boolean>();
const idleStreakCounts = new Map<WebChatTargetId, number>();
const pausedStreakCounts = new Map<WebChatTargetId, number>();

let statusListener:
  | ((statuses: Record<WebChatTargetId, WebChatStatus>) => void)
  | null = null;

let responsePushListener:
  | ((payload: WebChatResponsePushedPayload) => void)
  | null = null;

let onGenerationCompleteHandler:
  | ((chatKeyOrTarget: string) => void | Promise<void>)
  | null = null;

let liveStatusTimer: NodeJS.Timeout | null = null;

export function getWebChatStatuses(): Record<WebChatTargetId, WebChatStatus> {
  const result = {} as Record<WebChatTargetId, WebChatStatus>;
  const targets = [
    WEB_CHAT_PROFILES.deepseek,
    WEB_CHAT_PROFILES.qwen,
    WEB_CHAT_PROFILES.glm,
    WEB_CHAT_PROFILES.chatgpt,
    WEB_CHAT_PROFILES.gemini,
  ];
  for (const target of targets) {
    result[target.id] = statuses.get(target.id) ?? "idle";
  }
  return result;
}

export function setWebChatStatusListener(
  listener: ((statuses: Record<WebChatTargetId, WebChatStatus>) => void) | null,
): void {
  statusListener = listener;
}

export function setWebChatResponsePushListener(
  listener: ((payload: WebChatResponsePushedPayload) => void) | null,
): void {
  responsePushListener = listener;
}

export function notifyResponsePush(payload: WebChatResponsePushedPayload): void {
  responsePushListener?.(payload);
}

export function setOnGenerationComplete(
  handler: ((chatKeyOrTarget: string) => void | Promise<void>) | null,
): void {
  onGenerationCompleteHandler = handler;
}

export function setStatus(target: WebChatTargetId, status: WebChatStatus): void {
  const prev = statuses.get(target) ?? "idle";
  if (prev === status) return;
  statuses.set(target, status);
  statusListener?.(getWebChatStatuses());
}

export function markGenerationObserved(
  targetId: WebChatTargetId,
  observed: boolean,
): void {
  generationObserved.set(targetId, observed);
}

export function resetIdleStreak(
  targetId: WebChatTargetId,
  count: number = 0,
): void {
  idleStreakCounts.set(targetId, count);
}

export function buildStatusInspectionScript(profile: WebChatProfile): string {
  return `(() => {
  // If deliverPrompt page script explicitly flagged paused or working, honor it immediately
  if (window.__AnythingButProPlanWebChatStatus === 'paused') return 'paused';
  if (window.__AnythingButProPlanWebChatStatus === 'working') return 'working';

  const isVisible = (el) => {
    if (!el) return false;
    return !!(el.offsetWidth || el.offsetHeight || (el.getClientRects && el.getClientRects().length > 0));
  };

  // 1. Detect PAUSED state
  const isPaused = () => {
    ${profile.getIsPausedScript()}
  };
  if (isPaused()) return 'paused';

  // 2. Detect WORKING state
  const stopSels = ${JSON.stringify(profile.stopSelectors)};
  const isGenerating = () => {
    ${profile.getIsGeneratingScript()}
  };
  if (isGenerating()) return 'working';

  // 3. Detect BUSY state
  const isBusy = () => {
    ${profile.getIsBusyScript()}
  };
  if (isBusy()) return 'working';

  ${
    profile.getIsErrorScript
      ? `
  // 3.5. Detect SERVER ERROR / BUSY state
  const isError = () => {
    ${profile.getIsErrorScript()}
  };
  const errorMsg = isError();
  if (errorMsg) return 'error:' + errorMsg;
  `
      : ''
  }

  // 4. Assistant message text streaming/growth detection
  const respSels = ${JSON.stringify(profile.responseSelectors)};
  for (const sel of respSels) {
    const nodes = document.querySelectorAll(sel);
    if (nodes && nodes.length > 0) {
      const last = nodes[nodes.length - 1];
      if (isVisible(last)) {
        const text = (last.textContent || '').trim();
        if (text.length > 0) {
          if (window.__AnythingButProPlanLastObservedNode === undefined) {
            window.__AnythingButProPlanLastObservedNode = last;
            window.__AnythingButProPlanLastObservedText = text;
          } else if (window.__AnythingButProPlanLastObservedNode !== last) {
            window.__AnythingButProPlanLastObservedNode = last;
            window.__AnythingButProPlanLastObservedText = text;
            return 'working';
          } else if (typeof window.__AnythingButProPlanLastObservedText === 'string') {
            // Require text to grow noticeably to avoid false triggers on "Copy" -> "Copied" label changes or tooltip toggles
            if (text.length > window.__AnythingButProPlanLastObservedText.length + 5) {
              window.__AnythingButProPlanLastObservedText = text;
              return 'working';
            }
            window.__AnythingButProPlanLastObservedText = text;
          }
        }
      }
      break;
    }
  }

  return 'idle';
})()`;
}

export async function pollOpenWindowsStatus(): Promise<void> {
  const openWindows = getAllWindows();
  if (openWindows.length === 0) {
    if (liveStatusTimer !== null) {
      clearTimeout(liveStatusTimer);
      liveStatusTimer = null;
    }
    return;
  }

  for (const [chatKey, win] of openWindows) {
    const targetId = getWindowTarget(chatKey);
    if (!targetId) {
      deleteWindow(chatKey);
      continue;
    }
    if (win.isDestroyed() || win.webContents.isDestroyed()) {
      deleteWindow(chatKey);
      idleStreakCounts.delete(targetId);
      generationObserved.delete(targetId);
      setStatus(targetId, "idle");
      continue;
    }
    if (typeof win.webContents.isLoading === "function" && win.webContents.isLoading()) continue;
    try {
      const profile = getWebChatProfile(targetId);
      const rawStatus = (await win.webContents.executeJavaScript(
        buildStatusInspectionScript(profile),
        true,
      )) as string;

      const isError = typeof rawStatus === "string" && rawStatus.startsWith("error:");
      const status: WebChatStatus = isError ? "error" : (rawStatus as WebChatStatus);

      const current = statuses.get(targetId) ?? "idle";

      if (isError) {
        idleStreakCounts.set(targetId, 0);
        pausedStreakCounts.delete(targetId);
        setStatus(targetId, "error");
        const errMsg = rawStatus.slice(6);
        NotificationService.triggerIntervention({
          targetId,
          type: "server_busy",
          title: `${profile.label} Server Busy`,
          message: errMsg || `${profile.label} server is busy or encountered an error.`,
        });
      } else if (status === "working") {
        idleStreakCounts.set(targetId, 0);
        pausedStreakCounts.delete(targetId);
        generationObserved.set(targetId, true);
        setStatus(targetId, "working");
      } else if (status === "paused") {
        idleStreakCounts.set(targetId, 0);
        const pStreak = (pausedStreakCounts.get(targetId) ?? 0) + 1;
        pausedStreakCounts.set(targetId, pStreak);
        setStatus(targetId, "paused");
        if (pStreak >= 3) {
          NotificationService.triggerIntervention({
            targetId,
            type: "continue_needed",
            title: `${profile.label} Generation Paused`,
            message: `${profile.label} generation paused. Click Continue in the web chat tab to resume.`,
          });
        }
      } else if (status === "idle") {
        pausedStreakCounts.delete(targetId);
        const streak = (idleStreakCounts.get(targetId) ?? 0) + 1;
        idleStreakCounts.set(targetId, streak);

        if (current === "working" || current === "paused") {
          if (streak >= IDLE_CONFIRMATION_THRESHOLD) {
            setStatus(targetId, "idle");
            if (generationObserved.get(targetId) === true) {
              generationObserved.set(targetId, false);
              if (onGenerationCompleteHandler) {
                void onGenerationCompleteHandler(chatKey);
              }
            }
          }
        } else {
          setStatus(targetId, "idle");
        }
      }
    } catch {
      // Window navigating or busy; ignore
    }
  }
}

async function runPollerCycle(): Promise<void> {
  await pollOpenWindowsStatus();
  if (getWindowCount() === 0) {
    stopStatusPoller();
    return;
  }
  liveStatusTimer = setTimeout(() => {
    void runPollerCycle();
  }, STATUS_POLL_INTERVAL_MS);
  liveStatusTimer.unref?.();
}

export function ensureStatusPoller(): void {
  if (liveStatusTimer !== null) return;
  liveStatusTimer = setTimeout(() => {
    void runPollerCycle();
  }, STATUS_POLL_INTERVAL_MS);
  liveStatusTimer.unref?.();
}

export function stopStatusPoller(): void {
  if (liveStatusTimer !== null) {
    clearTimeout(liveStatusTimer);
    liveStatusTimer = null;
  }
}

export function resetStatusState(): void {
  stopStatusPoller();
  idleStreakCounts.clear();
  pausedStreakCounts.clear();
  generationObserved.clear();
  statuses.clear();
}

export function cleanTargetStatus(targetId: WebChatTargetId): void {
  idleStreakCounts.delete(targetId);
  pausedStreakCounts.delete(targetId);
  generationObserved.delete(targetId);
  setStatus(targetId, "idle");
  if (getWindowCount() === 0) {
    stopStatusPoller();
  }
}

onWindowClosed((_chatKey, targetId) => {
  cleanTargetStatus(targetId);
});

onWindowLoaded(() => {
  void pollOpenWindowsStatus();
});

// Testing helpers
export function _setStatusForTest(
  targetId: WebChatTargetId,
  status: WebChatStatus,
): void {
  setStatus(targetId, status);
}

export function _setGenerationObservedForTest(
  targetId: WebChatTargetId,
  observed: boolean,
): void {
  generationObserved.set(targetId, observed);
}

export async function _pollOpenWindowsStatusForTest(): Promise<void> {
  await pollOpenWindowsStatus();
}
