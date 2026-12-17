import type { ActionInput } from './protocol'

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

// A malformed entry is refused, not skipped: skipping it could let a later entry send the ticket
// to the wrong repository.
export function projectMap(setting: string): { label: string; project: string }[] {
  return setting.split(',').filter(entry => entry.trim()).map(entry => {
    const [label, project, ...rest] = entry.split('=').map(part => part.trim())
    if (!label || !project || rest.length) throw new Error(`labelProjects entry ${JSON.stringify(entry.trim())} must be label=project.`)
    return { label: label.toLowerCase(), project }
  })
}
// The first entry that names one of the ticket's labels wins, whatever order the ticket lists them in.
export function projectOf(map: ReturnType<typeof projectMap>, labels: string[]): string | undefined {
  const own = new Set(labels.map(label => label.trim().toLowerCase()))
  return map.find(entry => own.has(entry.label))?.project
}
export function mappedProject(setting: string, id: string, labels: string[]): string {
  const project = projectOf(projectMap(setting), labels)
  if (!project) throw new Error(`${id} has no label that labelProjects maps to an Orca project. Nothing was created.`)
  return project
}
