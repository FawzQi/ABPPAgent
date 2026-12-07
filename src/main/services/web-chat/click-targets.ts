import path from 'node:path'
import { BrowserWindow, clipboard } from 'electron'
import type { WebChatTargetId, ClickRole, ClickTarget, ClickTargetMap } from '@shared/types'
import { getStorageDir, readJsonSafe, writeJsonAtomic } from '../db/database'

/**
 * Coordinate-based click targets. Some providers (and any provider after a
 * redesign) are driven by real mouse coordinates the operator picks once,
 * instead of brittle CSS selectors. Stored per web-chat profile (target id).
 */
export const CLICK_ROLES: ClickRole[] = ['input', 'send', 'copy', 'stop', 'continue']

export type { ClickRole, ClickTarget, ClickTargetMap }

/** Real OS clipboard needs a settle after paste/copy dispatch. */
export const CLICK_CLIPBOARD_SETTLE_MS = 1500

const PICK_FLAG = '__AnythingButProPlanPicked'
const PICK_ARM_FLAG = '__AnythingButProPlanPickArmed'

function getFilePath(): string {
  return path.join(getStorageDir(), 'web-chat-click-targets.json')
}

function readAll(): ClickTargetMap {
  return readJsonSafe<ClickTargetMap>(getFilePath(), {})
}

function writeAll(map: ClickTargetMap): void {
  writeJsonAtomic(getFilePath(), map)
}

export function getClickTarget(targetId: WebChatTargetId, role: ClickRole): ClickTarget | null {
  return readAll()[targetId]?.[role] ?? null
}

export function getClickTargetsForTarget(targetId: WebChatTargetId): Partial<Record<ClickRole, ClickTarget>> {
  return readAll()[targetId] ?? {}
}

export function getAllClickTargets(): ClickTargetMap {
  return readAll()
}

export function setClickTarget(targetId: WebChatTargetId, role: ClickRole, x: number, y: number): ClickTarget {
  const map = readAll()
  const target: ClickTarget = { x: Math.round(x), y: Math.round(y), updatedAt: Date.now() }
  map[targetId] = { ...(map[targetId] ?? {}), [role]: target }
  writeAll(map)
  return target
}

export function clearClickTarget(targetId: WebChatTargetId, role: ClickRole): void {
  const map = readAll()
  if (!map[targetId]) return
  delete map[targetId][role]
  if (Object.keys(map[targetId]).length === 0) delete map[targetId]
  writeAll(map)
}

export function clearClickTargetsForTarget(targetId: WebChatTargetId): void {
  const map = readAll()
  delete map[targetId]
  writeAll(map)
}

export function _resetClickTargetsForTest(): void {
  writeAll({})
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isUsable(win: BrowserWindow | undefined | null): win is BrowserWindow {
  return !!win && !win.isDestroyed() && !win.webContents.isDestroyed()
}

/**
 * Dispatch a real synthetic left click at window-content coordinates via
 * Chromium input events. Works whether or not the window has OS focus.
 */
export async function clickAt(win: BrowserWindow, x: number, y: number): Promise<boolean> {
  if (!isUsable(win)) return false
  try {
    // Hover first so providers that reveal action buttons on hover arm the spot.
    win.webContents.sendInputEvent({ type: 'mouseMove', x, y })
    await sleep(80)
    win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
    await sleep(30)
    win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
    await sleep(50)
    return true
  } catch {
    return false
  }
}

/**
 * Focus the input at its saved coordinate, paste the prompt via Ctrl+V using a
 * real clipboard round-trip, then restore the operator's clipboard.
 */
export async function pasteIntoAt(
  win: BrowserWindow,
  target: ClickTarget,
  text: string,
): Promise<boolean> {
  if (!isUsable(win)) return false
  const previousClipboard = await clipboard.readText().catch(() => '')
  try {
    await clipboard.writeText(text)
    const clicked = await clickAt(win, target.x, target.y)
    if (!clicked) return false
    await sleep(120)

    const mod = process.platform === 'darwin' ? 'meta' : 'control'
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: mod })
    win.webContents.sendInputEvent({ type: 'char', keyCode: 'v', modifiers: [mod] })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: mod })
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'V', modifiers: [mod] })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'V', modifiers: [mod] })

    await sleep(CLICK_CLIPBOARD_SETTLE_MS)
    return true
  } catch {
    return false
  } finally {
    try {
      await clipboard.writeText(previousClipboard)
    } catch {}
  }
}

/**
 * Click the saved copy coordinate, then read the copied markdown from the OS
 * clipboard. Returns null when nothing was captured.
 */
export async function copyFromAt(win: BrowserWindow, target: ClickTarget): Promise<string | null> {
  if (!isUsable(win)) return null
  const sentinel = `__AnythingButProPlan_${Date.now()}__`
  const previousClipboard = await clipboard.readText().catch(() => '')
  try {
    await clipboard.writeText(sentinel)
    const clicked = await clickAt(win, target.x, target.y)
    if (!clicked) return null
    await sleep(CLICK_CLIPBOARD_SETTLE_MS)

    const text = await clipboard.readText().catch(() => '')
    if (!text || text === sentinel) return null
    return text
  } catch {
    return null
  } finally {
    try {
      await clipboard.writeText(previousClipboard)
    } catch {}
  }
}

export interface PickedPoint {
  x: number
  y: number
}

/**
 * Arm an in-page overlay capturing the next click's content coordinates.
 * Resolves with the picked point, or null if the window closed / no click.
 */
export async function armCoordinatePicker(
  win: BrowserWindow,
  timeoutMs = 60_000,
): Promise<PickedPoint | null> {
  if (!isUsable(win)) return null
  try {
    await win.webContents.executeJavaScript(
      `(() => {
        if (window.${PICK_ARM_FLAG}) return;
        window.${PICK_ARM_FLAG} = true;
        window.${PICK_FLAG} = null;
        const overlay = document.createElement('div');
        overlay.id = '__AnythingButProPlanPickOverlay';
        overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;cursor:crosshair;background:rgba(56,189,248,0.08);';
        const hint = document.createElement('div');
        hint.textContent = 'Click the target position (Esc to cancel)';
        hint.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);background:#16181d;color:#e6e8eb;padding:8px 14px;border-radius:8px;border:1px solid #2c3038;font:13px system-ui;z-index:2147483647;';
        const onKey = (e) => { if (e.key === 'Escape') done(null); };
        const done = (pt) => {
          window.${PICK_FLAG} = pt;
          overlay.remove();
          hint.remove();
          window.removeEventListener('keydown', onKey, true);
        };
        overlay.addEventListener('click', (e) => {
          e.preventDefault(); e.stopPropagation();
          done({ x: Math.round(e.clientX), y: Math.round(e.clientY) });
        }, true);
        window.addEventListener('keydown', onKey, true);
        document.body.appendChild(overlay);
        document.body.appendChild(hint);
      })()`,
      true,
    )
  } catch {
    return null
  }

  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (!isUsable(win)) return null
    await sleep(200)
    try {
      const picked = (await win.webContents.executeJavaScript(
        `window.${PICK_FLAG}`,
        true,
      )) as PickedPoint | null
      if (picked && typeof picked.x === 'number' && typeof picked.y === 'number') {
        try {
          await win.webContents.executeJavaScript(
            `window.${PICK_ARM_FLAG} = false; window.${PICK_FLAG} = null;`,
            true,
          )
        } catch {}
        return picked
      }
    } catch {
      return null
    }
  }

  try {
    await win.webContents.executeJavaScript(
      `(() => { const o = document.getElementById('__AnythingButProPlanPickOverlay'); if (o) o.remove(); window.${PICK_ARM_FLAG} = false; window.${PICK_FLAG} = null; })()`,
      true,
    )
  } catch {}
  return null
}
