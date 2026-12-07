import type { WebChatTargetId } from '@shared/types'

export interface WebChatProfile {
  id: WebChatTargetId
  label: string
  url: string
  inputSelectors: string[]
  sendSelectors: string[]
  responseSelectors: string[]
  stopSelectors: string[]
  copySelectors: string[]
  fileSelectors?: string[]
  /** Regex source matching provider sign-in/auth URLs (e.g. `/(?:sign_in|login)/`). */
  loginUrlPattern?: string

  /**
   * Generates in-page JS snippet to inject the prompt text into the editor.
   * Receives the variable name of the prompt string in scope (e.g. 'prompt').
   */
  getInjectPromptScript: (promptVarName: string) => string

  /**
   * Generates in-page JS snippet to submit the prompt.
   */
  getSubmitScript: () => string

  /**
   * When true, prompt text injection is driven directly from the main process
   * via Chrome DevTools Protocol (`Input.insertText`) instead of in-page
   * synthetic paste or `execCommand`. Critical for ProseMirror/React editors
   * like ChatGPT that reject synthetic events in background windows.
   */
  useCdpInjection?: boolean

  /**
   * When true, the driver injects the prompt via the page script but submits
   * with a real main-process Enter key (`webContents.sendInputEvent`) instead
   * of an in-page synthetic click/keypress. Providers that gate submission on
   * a trusted input event (ChatGPT's send button stays disabled for synthetic
   * events) need this.
   */
  submitViaTrustedEnter?: boolean

  /**
   * When true, the driver uses saved mouse coordinates (Tools & Delays →
   * Coordinates) for every step of the send pipeline: click the input box,
   * paste the prompt, click the send button, then click the copy button to
   * read the reply. This bypasses DOM injection entirely, which is necessary
   * for editors like ChatGPT's ProseMirror that reject synthetic paste/Enter.
   * If any required coordinate is missing, delivery fails hard rather than
   * silently falling back to the selector path — the operator asked for
   * coordinate mode explicitly.
   */
  useCoordinateDelivery?: boolean

  /**
   * Generates in-page JS snippet returning boolean indicating if generation is in progress.
   */
  getIsGeneratingScript: () => string

  /**
   * Generates in-page JS snippet returning clickable element if paused/waiting for continuation, or null.
   */
  getIsPausedScript: () => string

  /**
   * Generates in-page JS snippet returning boolean indicating if a 'Stopped' sign or interrupted badge is visible.
   */
  getHasStoppedSignScript?: () => string

  /**
   * Generates in-page JS snippet returning boolean indicating busy/thinking indicator.
   */
  getIsBusyScript: () => string

  /**
   * Generates in-page JS snippet returning string error message if server is busy/down/rate-limited, or null.
   */
  getIsErrorScript?: () => string

  /**
   * Generates in-page JS snippet returning clean response or pruning provider-specific UI elements.
   * Operates on cloned DOM node in variable 'clone'.
   */
  getCleanResponseScript: () => string
}
