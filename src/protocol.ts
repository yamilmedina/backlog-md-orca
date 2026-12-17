export type BacklogTask = {
  id: string
  title: string
  status: string
  labels: string[]
  priority?: string | null
  acceptanceCriteriaCompleted?: number
  acceptanceCriteriaCount?: number
  updatedAt?: string | null
  archived?: boolean
  path?: string
}

export type PluginSettings = {
  boardPath: string
  labelProjects: string
  backlogPath: string
  counterStatus: string
  showDone: boolean
  startCommand: string
  dispatchPrompt: string
  agents: string
}

export type TaskSnapshot = {
  state: 'loading' | 'ready' | 'no-workspace' | 'no-backlog' | 'cli-missing' | 'cli-error' | 'schema-error'
  /** The focused workspace, or the boardPath setting when a shared board is read. Requests echo it. */
  workspaceId: string | null
  tasks: BacklogTask[]
  statuses: string[]
  message: string
  settings?: PluginSettings
  /** Mirrors settings.showDone for the panel. */
  showDone?: boolean
}

export type ActionInput = { workspaceId: string; id: string; agent: string; action: 'start' | 'dispatch' }
export type ActionPreview = { token: string; description: string }

declare module 'orca' {
  interface PluginRequests {
    'tasks.prepare': { input: ActionInput; output: ActionPreview }
    'tasks.confirm': { input: { token: string }; output: { created: true } }
    'tasks.get': { output: TaskSnapshot }
    'tasks.open': { input: { workspaceId: string; id: string }; output: { opened: true } }
  }
  interface PluginPanelEvents {
    'tasks.changed': TaskSnapshot
  }
}
