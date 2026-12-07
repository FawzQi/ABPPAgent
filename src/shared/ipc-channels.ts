export const IPC_CHANNELS = {
  // Sessions
  GET_SESSIONS: 'agent:get-sessions',
  CREATE_SESSION: 'agent:create-session',
  SELECT_SESSION: 'agent:select-session',
  DELETE_SESSION: 'agent:delete-session',
  UPDATE_SESSION_SETTINGS: 'agent:update-session-settings',

  // Targets
  GET_TARGETS: 'agent:get-targets',
  OPEN_TARGET_WINDOW: 'agent:open-target-window',
  SET_TARGET_ACTIVE: 'agent:set-target-active',
  SYNC_WEB_CHAT_DOCK: 'agent:sync-web-chat-dock',
  EVENT_WEB_CHAT_DOCK_REVEAL: 'agent:event-web-chat-dock-reveal',

  // Execution
  SEND_USER_MESSAGE: 'agent:send-user-message',
  APPROVE_TOOL_CALL: 'agent:approve-tool-call',
  REJECT_TOOL_CALL: 'agent:reject-tool-call',
  RESPOND_TO_USER_INPUT: 'agent:respond-to-user-input',
  ABORT_AGENT: 'agent:abort-agent',
  RETRY_LAST_TURN: 'agent:retry-last-turn',
  ROLLBACK_TURN: 'agent:rollback-turn',
  ROLLBACK_LAST_TURN: 'agent:rollback-last-turn',
  GET_RUN_LOG: 'agent:get-run-log',

  // Workspace
  SELECT_WORKSPACE_FOLDER: 'agent:select-workspace-folder',
  GET_WORKSPACE_TREE: 'agent:get-workspace-tree',
  GET_FILE_CONTENT: 'agent:get-file-content',
  GET_MODIFIED_FILES: 'agent:get-modified-files',

  // Git & Source Control
  GIT_GET_STATUS: 'agent:git-get-status',
  GIT_STAGE_FILE: 'agent:git-stage-file',
  GIT_STAGE_ALL: 'agent:git-stage-all',
  GIT_UNSTAGE_FILE: 'agent:git-unstage-file',
  GIT_DISCARD_FILE: 'agent:git-discard-file',
  GIT_DISCARD_ALL: 'agent:git-discard-all',
  GIT_COMMIT: 'agent:git-commit',
  GIT_DIFF: 'agent:git-diff',
  GIT_INIT: 'agent:git-init',

  // Custom Tools Settings
  UPDATE_CUSTOM_TOOLS: 'agent:update-custom-tools',
  GET_CUSTOM_TOOLS: 'agent:get-custom-tools',

  // File Suggestion & AI Settings
  GET_FILE_SUGGESTION_SETTINGS: 'agent:get-file-suggestion-settings',
  SAVE_FILE_SUGGESTION_SETTINGS: 'agent:save-file-suggestion-settings',
  GET_AI_PROVIDERS: 'agent:get-ai-providers',

  // Prompt Settings
  GET_PROMPTS: 'agent:get-prompts',
  SAVE_PROMPT: 'agent:save-prompt',
  RESET_PROMPT: 'agent:reset-prompt',
  RESET_ALL_PROMPTS: 'agent:reset-all-prompts',

  // Base Prompt (backward compatibility)
  GET_BASE_PROMPT: 'agent:get-base-prompt',
  SAVE_BASE_PROMPT: 'agent:save-base-prompt',
  RESET_BASE_PROMPT: 'agent:reset-base-prompt',

  // Skills Management
  GET_SKILLS: 'agent:get-skills',
  GET_SKILL_CONTENT: 'agent:get-skill-content',
  TOGGLE_SKILL: 'agent:toggle-skill',
  TOGGLE_ALL_SKILLS: 'agent:toggle-all-skills',
  INSTALL_SKILL: 'agent:install-skill',
  DELETE_SKILL: 'agent:delete-skill',
  OPEN_SKILLS_FOLDER: 'agent:open-skills-folder',
  PICK_LOCAL_SKILL_DIRECTORY: 'agent:pick-local-skill-directory',

  // Interventions
  DISMISS_INTERVENTION: 'agent:dismiss-intervention',
  SCRAPE_WEB_CHAT_RESPONSE: 'agent:scrape-web-chat-response',
  GET_CLICK_TARGETS: 'agent:get-click-targets',
  PICK_CLICK_TARGET: 'agent:pick-click-target',
  SET_CLICK_TARGET: 'agent:set-click-target',
  CLEAR_CLICK_TARGET: 'agent:clear-click-target',

  // Push Events (Main -> Renderer)
  EVENT_TIMELINE_UPDATE: 'agent-event:timeline-update',
  EVENT_SESSION_UPDATE: 'agent-event:session-update',
  EVENT_TARGET_STATUS_UPDATE: 'agent-event:target-status-update',
  EVENT_TERMINAL_CHUNK: 'agent-event:terminal-chunk',
  EVENT_AGENT_STATUS_CHANGE: 'agent-event:status-change',
  EVENT_INTERVENTION_NEEDED: 'agent-event:intervention-needed',
} as const
