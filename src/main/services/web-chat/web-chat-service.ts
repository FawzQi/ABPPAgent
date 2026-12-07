import type { BrowserWindow } from "electron";
import type {
  WebChatTargetId,
  WebChatTargetInfo,
} from "@shared/types";
import {
  WEB_CHAT_PROFILES,
  type WebChatProfile,
} from "./profiles";
import {
  openWebChat,
  destroyAllWindows,
  _setWindowForTest as _rawSetWindowForTest,
} from "./window-manager";
import {
  getWebChatStatuses,
  setWebChatStatusListener,
  setWebChatResponsePushListener,
  resetStatusState,
  cleanTargetStatus,
  _setStatusForTest,
  _setGenerationObservedForTest,
  _pollOpenWindowsStatusForTest,
} from "./status-tracker";
import {
  autoCopyLatestResponse,
  scrapeWebChatResponse,
  cleanTargetResponses,
  resetResponsesCache,
} from "./response-extractor";
import {
  sendToWebChat,
  sendDocumentToWebChat,
  cancelWebChat,
  clickContinueInWebChat,
  isChallengePage,
  type WebChatDocumentResult,
} from "./prompt-delivery";

export {
  openWebChat,
  getWebChatStatuses,
  setWebChatStatusListener,
  setWebChatResponsePushListener,
  autoCopyLatestResponse,
  scrapeWebChatResponse,
  sendToWebChat,
  sendDocumentToWebChat,
  cancelWebChat,
  clickContinueInWebChat,
  isChallengePage,
  type WebChatDocumentResult,
};

/**
 * Supported web chat targets configured via provider profiles.
 */
export const WEB_CHAT_TARGETS: WebChatProfile[] = [
  WEB_CHAT_PROFILES.deepseek,
  WEB_CHAT_PROFILES.qwen,
  WEB_CHAT_PROFILES.glm,
  WEB_CHAT_PROFILES.chatgpt,
  WEB_CHAT_PROFILES.gemini,
];

export function listWebChatTargets(): WebChatTargetInfo[] {
  return WEB_CHAT_TARGETS.map((t) => ({
    id: t.id,
    label: t.label,
    url: t.url,
  }));
}

/**
 * Close every open web chat window and reset state.
 */
export function closeAllWebChatWindows(): void {
  cancelWebChat();
  resetStatusState();
  destroyAllWindows();
  resetResponsesCache();
  for (const target of WEB_CHAT_TARGETS) {
    _setStatusForTest(target.id, "idle");
  }
}

/** @internal test helper */
export function _setWindowForTest(
  targetId: WebChatTargetId,
  win: BrowserWindow | null,
): void {
  _rawSetWindowForTest(targetId, win);
  if (!win) {
    cleanTargetStatus(targetId);
    cleanTargetResponses(targetId);
  }
}

export {
  _setStatusForTest,
  _setGenerationObservedForTest,
  _pollOpenWindowsStatusForTest,
};
