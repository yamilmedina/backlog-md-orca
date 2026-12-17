import type { BacklogTask, TaskSnapshot } from './protocol'

export const DEFAULT_PRIORITIES = ['High', 'Medium', 'Low']
export const DEFAULT_TYPES = ['bug', 'feature', 'enhancement', 'task', 'chore', 'docs', 'spike']

export const FIELDS = ['milestone', 'priority', 'type', 'label', 'assignee'] as const
export type Field = typeof FIELDS[number]
const TITLES: Record<Field, string> = { milestone: 'Milestone', priority: 'Priority', type: 'Type', label: 'Label', assignee: 'Assignee' }

// A choice is 'all', 'none' or `v:<value>`; the prefix keeps real values from colliding with the first two.
export const ALL = 'all'
export const NONE = 'none'
export const choiceOf = (value: string) => `v:${value}`

export type Filters = Record<Field, string> & { ready: boolean }
export const NO_FILTERS: Filters = { milestone: ALL, priority: ALL, type: ALL, label: ALL, assignee: ALL, ready: false }

export type FieldChoices = {
  field: Field
  title: string
  options: { value: string; label: string }[]
  hasNone: boolean
}
export type Choices = { fields: FieldChoices[]; ready: boolean }

// Priorities and types are compared ignoring case; everything else is exact.
const normal = (field: Field, value: string) => field === 'priority' || field === 'type' ? value.toLowerCase() : value

function rawValues(task: BacklogTask, field: Field): string[] {
  const list = field === 'milestone' ? [task.milestone] : field === 'priority' ? [task.priority] :
    field === 'type' ? [task.type] : field === 'label' ? task.labels : task.assignees ?? []
  return list.filter((value): value is string => typeof value === 'string' && value !== '')
}
const valuesOf = (task: BacklogTask, field: Field) => rawValues(task, field).map(value => normal(field, value))

// Statuses the panel lists: the last one only with showDone.
export const visibleStatuses = (snapshot: TaskSnapshot): string[] =>
  snapshot.showDone === true ? snapshot.statuses : snapshot.statuses.slice(0, -1)

export function filterChoices(snapshot: TaskSnapshot, statuses: string[]): Choices {
  // Only tickets the panel can show count.
  const tasks = snapshot.tasks.filter(task => !task.archived && statuses.includes(task.status))
  const fields: FieldChoices[] = []
  for (const field of FIELDS) {
    // Maps each comparable value to the first spelling seen.
    const used = new Map<string, string>()
    let hasNone = false
    for (const task of tasks) {
      const values = rawValues(task, field)
      if (!values.length) hasNone = true
      for (const raw of values) if (!used.has(normal(field, raw))) used.set(normal(field, raw), raw)
    }
    if (!used.size) continue
    const configured = field === 'priority' ? snapshot.board?.priorities ?? DEFAULT_PRIORITIES :
      field === 'type' ? snapshot.board?.types ?? DEFAULT_TYPES : []
    const spelling = new Map(configured.map((name, index) => [name.toLowerCase(), { name, index }]))
    const titles = new Map(snapshot.board?.milestones.map(item => [item.id, item.title]))
    const options = [...used.entries()].map(([value, raw]) => ({
      value: choiceOf(value), key: value,
      label: field === 'milestone' ? titles.get(value) || value : spelling.get(value)?.name ?? raw
    }))
    options.sort((a, b) => {
      if (field === 'priority' || field === 'type') {
        const left = spelling.get(a.key)?.index ?? Infinity
        const right = spelling.get(b.key)?.index ?? Infinity
        if (left !== right) return left - right
      }
      return (field === 'milestone' ? a.key : a.label).localeCompare(field === 'milestone' ? b.key : b.label, undefined, { numeric: true })
    })
    fields.push({ field, title: TITLES[field], options: options.map(({ value, label }) => ({ value, label })), hasNone })
  }
  return { fields, ready: tasks.some(task => typeof task.isReady === 'boolean') }
}

// Remembered choices that the board no longer offers count as "all".
export function resolveFilters(filters: Filters, choices: Choices): Filters {
  const next = { ...NO_FILTERS }
  for (const { field, options, hasNone } of choices.fields) {
    const choice = filters[field]
    if (options.some(option => option.value === choice) || (choice === NONE && hasNone)) next[field] = choice
  }
  next.ready = filters.ready && choices.ready
  return next
}

export function activeFilters(filters: Filters): number {
  return FIELDS.filter(field => filters[field] !== ALL).length + (filters.ready ? 1 : 0)
}

export function matchesFilters(task: BacklogTask, filters: Filters): boolean {
  if (filters.ready && task.isReady !== true) return false
  return FIELDS.every(field => {
    const choice = filters[field]
    if (choice === ALL) return true
    const values = valuesOf(task, field)
    return choice === NONE ? !values.length : values.some(value => choiceOf(value) === choice)
  })
}
