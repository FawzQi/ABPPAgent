/** Strip ANSI escape sequences so terminal colour codes never reach the model. */
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '')
}

/**
 * Bound long output while keeping both ends. Build and test failures usually
 * live at the tail, so head-only truncation silently hides the actionable part.
 */
export function truncateHeadTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const marker = `\n\n[Output truncated: ${text.length - maxChars} characters elided from the middle. Use a targeted read or search to inspect a smaller section.]\n\n`
  const keep = Math.max(0, maxChars - marker.length)
  const head = Math.ceil(keep * 0.6)
  const tail = Math.floor(keep * 0.4)
  return `${text.slice(0, head)}${marker}${text.slice(text.length - tail)}`
}
