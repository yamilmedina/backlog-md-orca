import type { ActionInput, TaskSnapshot } from './protocol'

// Orca's accepted agent identifiers, from the generated agent.resume contract (API 1.8).
const accepted = new Set('claude codebuddy codex qoder qoder-cn qwen-code gemini antigravity opencode opencode2 pi mimo-code droid grok devin omp prime-agent copilot cursor kimi muse zcode dsh jcode kiro hermes'.split(' '))
export const DISPATCH_UNAVAILABLE = 'Dispatch needs an empty Start command: a custom command creates its workspace outside Orca, so the plugin cannot target it with a prompt.'
export function agents(setting: string): string[] {
  return [...new Set(setting.split(',').map(value => value.trim()).filter(value => /^[a-z][a-z0-9-]{0,31}$/.test(value) && accepted.has(value)))]
}
export function validateAction(input: ActionInput, setting: string): void {
  if (typeof input.id !== 'string' || !/^[A-Za-z]+-\d+(\.\d+)?$/.test(input.id) || /[\r\n]/.test(input.id)) throw new Error('Invalid task id.')
  if (!agents(setting).includes(input.agent)) throw new Error('Agent is not an accepted agent in the Agents setting.')
  if (input.action !== 'start' && input.action !== 'dispatch') throw new Error('Invalid action.')
}
export function command(template: string, id: string, agent: string): string {
  // One pass prevents replacement values from becoming templates; unknown placeholders are refused.
  return template.replace(/\{([^{}]*)\}/g, (_match, key: string) => {
    if (key === 'id') return id
    if (key === 'num') return id.slice(id.indexOf('-') + 1)
    if (key === 'agent') return agent
    throw new Error(`Unsupported Start command placeholder: {${key}}.`)
  })
}

// Labels are free text, so match a project name ignoring case and outer spaces.
export function hasLabel(labels: string[], name: string): boolean {
  const wanted = name.trim().toLowerCase()
  return labels.some(label => label.trim().toLowerCase() === wanted)
}

// The focused project changes when a person moves between workspaces, and filter data when a milestone
// or config.yml is edited; neither changes the tickets an action is prepared for.
export function sameBoard(a: TaskSnapshot | null, b: TaskSnapshot | null): boolean {
  if (!a || !b) return a === b
  const board = ({ projects: _projects, focusedProject: _focused, board: _board, ...rest }: TaskSnapshot) => JSON.stringify(rest)
  return a === b || board(a) === board(b)
}
