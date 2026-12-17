export type BacklogTask = {
  id: string
  title: string
  status: string
  labels: string[]
  priority?: string | null
  milestone?: string | null
  type?: string | null
  assignees?: string[]
  isReady?: boolean
  acceptanceCriteriaCompleted?: number
  acceptanceCriteriaCount?: number
  updatedAt?: string | null
  archived?: boolean
  path?: string
}

export type PluginSettings = {
  boardPath: string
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
  /** Read from backlog/config.yml and backlog/milestones; absent until the worker has read them. */
  board?: { priorities: string[]; types: string[]; milestones: { id: string; title: string }[] }
  message: string
  settings?: PluginSettings
  /** Mirrors settings.showDone for the panel. */
  showDone?: boolean
  /** Shared board only: names of the local Git projects that at least one ticket label names, sorted. */
  projects?: string[]
  /** Shared board only: the project of the focused workspace, null when it has none. */
  focusedProject?: string | null
}

export type ActionInput = { workspaceId: string; id: string; agent: string; action: 'start' | 'dispatch'; projectId?: string }
export type ActionPreview = { kind: 'preview'; token: string; description: string }
/** A ticket on a shared board that does not name exactly one local Git project asks which to use. */
export type ProjectChoice = { kind: 'choose'; projects: { id: string; name: string; path: string }[] }

declare module 'orca' {
  interface PluginRequests {
    'tasks.prepare': { input: ActionInput; output: ActionPreview | ProjectChoice }
    'tasks.confirm': { input: { token: string }; output: { created: true } }
    'tasks.get': { output: TaskSnapshot }
    'tasks.open': { input: { workspaceId: string; id: string }; output: { opened: true } }
  }
  interface PluginPanelEvents {
    'tasks.changed': TaskSnapshot
  }
}
