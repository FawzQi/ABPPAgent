import { app, BrowserWindow, WebContentsView, type WebContents } from "electron";
import type { WebChatDockSyncPayload, WebChatTargetId } from "@shared/types";
import { getWebChatProfile, type WebChatProfile } from "./profiles";

export const PARTITION = "persist:AnythingButProPlan-webchat";

export const GOOGLE_AUTH_FIREFOX_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:138.0) Gecko/20100101 Firefox/138.0";

export const GOOGLE_AUTH_HOSTS = ["accounts.google.com", "accounts.youtube.com"];

export function isGoogleAuthHost(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return GOOGLE_AUTH_HOSTS.some(
      (candidate) => host === candidate || host.endsWith(`.${candidate}`),
    );
  } catch {
    return false;
  }
}

/**
 * Google refuses embedded Chromium at the first sign-in POST. An OAuth popup is
 * constructed by Chromium from `app.userAgentFallback` before any per-window
 * override can run, so the fallback must already be the Firefox string. Provider
 * windows then get the Chrome string explicitly (see `ensureWindow`), which means
 * popups they open inherit Firefox and their own page stays Chrome.
 */
export function installWebChatUserAgent(): void {
  if (app) app.userAgentFallback = GOOGLE_AUTH_FIREFOX_UA;
}

/**
 * Keep each window's own `navigator.userAgent` in step with the UA its requests
 * carry. Google compares the two and treats a mismatch as tampering.
 */
if (typeof app?.on === "function") {
  app.on("web-contents-created", (_event, contents: WebContents) => {
    contents.on(
      "did-start-navigation",
      (_navEvent, url, isInPlace, isMainFrame) => {
        if (!isMainFrame || isInPlace) return;
        contents.setUserAgent(
          isGoogleAuthHost(url) ? GOOGLE_AUTH_FIREFOX_UA : plainChromeUserAgent(),
        );
      },
    );
  });
}

/**
 * Build a Chrome user-agent string for the platform this process is running
 * on, using the Chromium version Electron was built against.
 */
export function plainChromeUserAgent(): string {
  const chrome = process.versions.chrome ?? "120.0.0.0";
  let platform = "X11; Linux x86_64";
  if (process.platform === "darwin") {
    platform = "Macintosh; Intel Mac OS X 10_15_7";
  } else if (process.platform === "win32") {
    platform = "Windows NT 10.0; Win64; x64";
  }
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Window identity. The agent gives every session its own conversation window
 * so two sessions on the same provider cannot read each other's replies. The
 * manual "open provider" UI uses a `preview:` key.
 */
export type ChatKey = string;

export function chatKeyForSession(sessionId: string): ChatKey {
  return `session:${sessionId}`;
}

export function previewChatKey(targetId: WebChatTargetId): ChatKey {
  return `preview:${targetId}`;
}

/** Accept a raw target id (legacy/preview) or an explicit chat key. */
export function resolveChatKey(keyOrTarget: string): ChatKey {
  if (keyOrTarget.startsWith("session:") || keyOrTarget.startsWith("preview:")) {
    return keyOrTarget;
  }
  return previewChatKey(keyOrTarget as WebChatTargetId);
}

interface WindowEntry {
  win: BrowserWindow;
  view?: WebContentsView;
  targetId: WebChatTargetId;
}

const windows = new Map<ChatKey, WindowEntry>();
const windowClosedListeners = new Set<
  (chatKey: ChatKey, targetId: WebChatTargetId) => void
>();
const windowLoadedListeners = new Set<
  (chatKey: ChatKey, targetId: WebChatTargetId) => void
>();
const dockRevealListeners = new Set<(targetId: WebChatTargetId) => void>();

let hostWindow: BrowserWindow | null = null;
let dockState: {
  visible: boolean;
  targetId: WebChatTargetId | null;
  bounds: { x: number; y: number; width: number; height: number } | null;
} = {
  visible: false,
  targetId: null,
  bounds: null,
};

export function setHostWindow(win: BrowserWindow | null): void {
  hostWindow = win;
}

export function onDockReveal(
  listener: (targetId: WebChatTargetId) => void,
): () => void {
  dockRevealListeners.add(listener);
  return () => dockRevealListeners.delete(listener);
}

function notifyDockReveal(targetId: WebChatTargetId): void {
  for (const listener of dockRevealListeners) {
    listener(targetId);
  }
}

function applyDockLayout(): void {
  const validBounds =
    dockState.visible &&
    dockState.bounds &&
    dockState.bounds.width > 40 &&
    dockState.bounds.height > 40
      ? {
          x: Math.round(dockState.bounds.x),
          y: Math.round(dockState.bounds.y),
          width: Math.round(dockState.bounds.width),
          height: Math.round(dockState.bounds.height),
        }
      : null;

  let shownKey: ChatKey | null = null;
  if (validBounds && dockState.targetId) {
    // Prefer an active session view for this targetId, else preview view
    for (const [key, entry] of windows) {
      if (!entry.view || entry.targetId !== dockState.targetId) continue;
      if (entry.win.isDestroyed()) continue;
      if (key.startsWith("session:")) {
        shownKey = key;
        break;
      }
      if (!shownKey) shownKey = key;
    }
  }

  for (const [key, entry] of windows) {
    if (!entry.view) continue;
    try {
      if (entry.win.isDestroyed()) continue;
      if (validBounds && key === shownKey) {
        entry.view.setBounds(validBounds);
        entry.view.setVisible(true);
      } else {
        entry.view.setVisible(false);
      }
    } catch {}
  }
}

export async function syncWebChatDock(
  payload: WebChatDockSyncPayload,
): Promise<void> {
  dockState = {
    visible: Boolean(payload.visible),
    targetId: payload.targetId ?? dockState.targetId,
    bounds: payload.bounds ?? dockState.bounds,
  };

  if (dockState.visible && dockState.targetId) {
    const profile = getWebChatProfile(dockState.targetId);
    if (profile) {
      let hasExisting = false;
      for (const entry of windows.values()) {
        if (entry.targetId === profile.id && !entry.win.isDestroyed()) {
          hasExisting = true;
          break;
        }
      }
      if (!hasExisting) {
        await ensureWindow(previewChatKey(profile.id), profile);
      }
    }
  }

  applyDockLayout();
}

function createDockedViewAdapter(
  view: WebContentsView,
  targetId: WebChatTargetId,
): BrowserWindow {
  let destroyed = false;
  const closedCbs = new Set<() => void>();

  const adapter = {
    webContents: view.webContents,
    isDestroyed: () => destroyed || view.webContents.isDestroyed(),
    isVisible: () => !destroyed && view.getVisible(),
    show: () => {
      if (destroyed) return;
      dockState.targetId = targetId;
      notifyDockReveal(targetId);
      applyDockLayout();
    },
    showInactive: () => {
      if (destroyed) return;
      dockState.targetId = targetId;
      applyDockLayout();
    },
    focus: () => {
      if (destroyed || view.webContents.isDestroyed()) return;
      try {
        view.webContents.focus();
      } catch {}
    },
    loadURL: (url: string) => view.webContents.loadURL(url),
    on: (event: string, cb: () => void) => {
      if (event === "closed") closedCbs.add(cb);
      return adapter;
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      try {
        if (hostWindow && !hostWindow.isDestroyed()) {
          hostWindow.contentView.removeChildView(view);
        }
      } catch {}
      try {
        if (!view.webContents.isDestroyed()) {
          view.webContents.close();
        }
      } catch {}
      for (const cb of closedCbs) {
        try {
          cb();
        } catch {}
      }
      closedCbs.clear();
    },
  };

  return adapter as unknown as BrowserWindow;
}

export function onWindowClosed(
  listener: (chatKey: ChatKey, targetId: WebChatTargetId) => void,
): () => void {
  windowClosedListeners.add(listener);
  return () => windowClosedListeners.delete(listener);
}

export function onWindowLoaded(
  listener: (chatKey: ChatKey, targetId: WebChatTargetId) => void,
): () => void {
  windowLoadedListeners.add(listener);
  return () => windowLoadedListeners.delete(listener);
}

export function getWindow(keyOrTarget: string): BrowserWindow | undefined {
  return windows.get(resolveChatKey(keyOrTarget))?.win;
}

export function getWindowTarget(
  keyOrTarget: string,
): WebChatTargetId | undefined {
  return windows.get(resolveChatKey(keyOrTarget))?.targetId;
}

export function getAllWindows(): [ChatKey, BrowserWindow][] {
  return Array.from(windows.entries()).map(([key, entry]) => [key, entry.win]);
}

export function getChatKeyForWindow(win: BrowserWindow): ChatKey | undefined {
  for (const [key, entry] of windows) {
    if (entry.win === win) return key;
  }
  return undefined;
}

export function getWindowCount(): number {
  return windows.size;
}

export function deleteWindow(keyOrTarget: string): void {
  const key = resolveChatKey(keyOrTarget);
  const entry = windows.get(key);
  windows.delete(key);
  if (entry) {
    for (const listener of windowClosedListeners) {
      listener(key, entry.targetId);
    }
  }
}

export function _setWindowForTest(
  targetId: WebChatTargetId | ChatKey,
  win: BrowserWindow | null,
): void {
  const key = resolveChatKey(targetId);
  if (win) {
    const target = getWebChatProfile(
      (key.startsWith("preview:")
        ? key.slice("preview:".length)
        : targetId) as WebChatTargetId,
    );
    windows.set(key, { win, targetId: (target?.id ?? targetId) as WebChatTargetId });
  } else {
    const entry = windows.get(key);
    windows.delete(key);
    for (const listener of windowClosedListeners) {
      listener(key, entry?.targetId ?? (targetId as WebChatTargetId));
    }
  }
}

/**
 * Evict the oldest non-preview window when the cap is exceeded. Active agent
 * runs are protected by the caller (the target queue keeps one active job).
 */
const MAX_SESSION_WINDOWS = 4;
function evictOldestIfNeeded(): void {
  if (windows.size <= MAX_SESSION_WINDOWS) return;
  for (const [key, entry] of windows) {
    if (key.startsWith("preview:")) continue;
    if (entry.win.isDestroyed()) {
      windows.delete(key);
      continue;
    }
    entry.win.destroy();
    windows.delete(key);
    break;
  }
}

let isSessionConfigured = false;

/**
 * Get the existing window for a target, or create and load one.
 */
export async function ensureWindow(chatKey: ChatKey, target: WebChatProfile): Promise<BrowserWindow> {
  const existing = windows.get(chatKey);
  if (existing && !existing.win.isDestroyed()) return existing.win;

  // One window per provider. If the user already opened (or an earlier run
  // created) a window for this target under a different key, adopt it instead
  // of spawning a duplicate. Two windows for one provider is the bug where a
  // prompt lands in a hidden window the user never sees.
  for (const [key, entry] of windows) {
    if (entry.targetId !== target.id) continue;
    if (entry.win.isDestroyed()) {
      windows.delete(key);
      continue;
    }
    if (key !== chatKey) {
      windows.delete(key);
      windows.set(chatKey, entry);
    }
    return entry.win;
  }

  const useDockedView =
    Boolean(hostWindow && !hostWindow.isDestroyed()) &&
    typeof WebContentsView === "function";

  let win: BrowserWindow;
  let dockedView: WebContentsView | undefined;

  if (useDockedView && hostWindow) {
    dockedView = new WebContentsView({
      webPreferences: {
        partition: PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    dockedView.setBackgroundColor("#16181d");
    dockedView.setVisible(false);
    hostWindow.contentView.addChildView(dockedView);
    win = createDockedViewAdapter(dockedView, target.id);
  } else {
    win = new BrowserWindow({
      width: 1100,
      height: 820,
      show: false,
      title: `AnythingButProPlan — ${target.label}`,
      backgroundColor: "#16181d",
      autoHideMenuBar: true,
      webPreferences: {
        partition: PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
  }

  win.webContents.session.setUserAgent(plainChromeUserAgent());
  win.webContents.setUserAgent(plainChromeUserAgent());

  if (!isSessionConfigured) {
    isSessionConfigured = true;
    win.webContents.session.webRequest.onBeforeSendHeaders(
      { urls: ["https://*/*"] },
      (details, callback) => {
        const headers = details.requestHeaders;
        if (isGoogleAuthHost(details.url)) {
          for (const key of Object.keys(headers)) {
            const lower = key.toLowerCase();
            if (lower === "user-agent") {
              headers[key] = GOOGLE_AUTH_FIREFOX_UA;
            } else if (
              lower === "sec-ch-ua" ||
              lower === "sec-ch-ua-mobile" ||
              lower === "sec-ch-ua-platform" ||
              lower === "sec-ch-ua-full-version-list"
            ) {
              delete headers[key];
            }
          }
          callback({ requestHeaders: headers });
          return;
        }
        callback({ requestHeaders: headers });
      },
    );

    win.webContents.session.setPermissionRequestHandler(
      (_wc, permission, callback) => {
        callback(permission === "clipboard-sanitized-write");
      },
    );
  }

  win.webContents.setWindowOpenHandler(() => ({
    action: "allow",
    overrideBrowserWindowOptions: {
      width: 600,
      height: 750,
      autoHideMenuBar: true,
      webPreferences: {
        partition: PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    },
  }));

  win.webContents.on("did-create-window", (child) => {
    // The OAuth popup is built from app.userAgentFallback, so it already
    // reports Firefox. Pin it explicitly in case the opener overrode it.
    if (isGoogleAuthHost(child.webContents.getURL())) {
      child.webContents.setUserAgent(GOOGLE_AUTH_FIREFOX_UA);
    }
  });

  win.on("closed", () => {
    // The window may have been re-keyed (see ensureWindow target reuse), so
    // delete whichever key currently maps to this win rather than the key it
    // was created under.
    for (const [key, entry] of windows) {
      if (entry.win === win) {
        windows.delete(key);
        for (const listener of windowClosedListeners) {
          listener(key, target.id);
        }
        break;
      }
    }
  });

  const entry: WindowEntry = { win, view: dockedView, targetId: target.id };
  windows.set(chatKey, entry);
  evictOldestIfNeeded();
  applyDockLayout();

  win.webContents.on("did-finish-load", () => {
    for (const listener of windowLoadedListeners) {
      listener(chatKey, target.id);
    }
  });

  try {
    await win.loadURL(target.url);
  } catch (err) {
    console.warn(
      `[web-chat] Initial navigation for ${target.label} (${target.url}) encountered:`,
      describe(err),
    );
  }

  return win;
}

export async function scrollChatWindowToBottom(
  win: BrowserWindow,
  _target?: WebChatProfile,
): Promise<void> {
  try {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    await win.webContents.executeJavaScript(
      `(() => {
        try {
          window.scrollTo({ top: document.body.scrollHeight || document.documentElement.scrollHeight, behavior: 'instant' });
          if (document.documentElement) document.documentElement.scrollTop = document.documentElement.scrollHeight;
          if (document.body) document.body.scrollTop = document.body.scrollHeight;

          const all = document.querySelectorAll(
            'main, [class*="react-scroll-to-bottom" i], [class*="overflow" i], [class*="chat" i], [class*="conversation" i], [class*="message" i], [role="presentation"], [role="main"]'
          );
          for (const el of all) {
            if (el.scrollHeight > el.clientHeight && el.clientHeight > 80) {
              const style = window.getComputedStyle(el);
              const oy = style.overflowY;
              if (oy === 'auto' || oy === 'scroll' || oy === 'overlay' || el.tagName === 'MAIN') {
                const orig = el.style.scrollBehavior;
                el.style.scrollBehavior = 'auto';
                el.scrollTop = el.scrollHeight;
                if (orig) el.style.scrollBehavior = orig;
                else el.style.removeProperty('scroll-behavior');
              }
            }
          }

          const bottomEl = document.querySelector(
            'form, [class*="composer" i], footer, #prompt-textarea, .chat-input-editor, [class*="chat-input" i], [class*="bottom" i]'
          );
          if (bottomEl) {
            try { bottomEl.scrollIntoView({ behavior: 'instant', block: 'end' }); } catch {}
          }

          const downBtns = document.querySelectorAll(
            'button[aria-label*="bottom" i], button[aria-label*="scroll" i], button[aria-label*="向下" i], button[aria-label*="底部" i], [class*="scroll-to-bottom" i], [class*="scroll-bottom" i], [class*="scroll-down" i]'
          );
          for (const b of downBtns) {
            if (b.offsetParent !== null || b.offsetWidth > 0) {
              try { b.click(); } catch {}
            }
          }
        } catch {}
      })()`,
      true,
    );
  } catch {}
}

export async function openWebChat(targetId: WebChatTargetId): Promise<void> {
  const target = getWebChatProfile(targetId);
  if (!target) return;
  // During an agent run the conversation lives in a per-session window. Show
  // that one so the user lands on the login/continue prompt they must act on,
  // and only fall back to the preview window when no session window exists.
  let sessionWindow: BrowserWindow | undefined;
  for (const [key, entry] of windows) {
    if (!key.startsWith("session:")) continue;
    if (entry.targetId !== targetId) continue;
    if (entry.win.isDestroyed()) continue;
    sessionWindow = entry.win;
  }
  const win =
    sessionWindow ?? (await ensureWindow(previewChatKey(targetId), target));
  if (!win.isDestroyed()) {
    win.show();
    win.focus();
    void scrollChatWindowToBottom(win, target);
  }
}

export function destroyAllWindows(): void {
  for (const entry of windows.values()) {
    if (!entry.win.isDestroyed()) entry.win.destroy();
  }
  windows.clear();
}
