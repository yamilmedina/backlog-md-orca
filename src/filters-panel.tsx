import { atom, Button, Checkbox, Collapsible, read, Select, set, Stack } from 'orca'
import {
  activeFilters, ALL, filterChoices, FIELDS, NO_FILTERS, NONE, resolveFilters, type Choices, type Filters
} from './filters'
import type { TaskSnapshot } from './protocol'

// Remembered per board, most recently changed first: milestone ids repeat across boards.
type Entry = { workspaceId: string; filters: Partial<Filters> }
const MAX_BOARDS = 20
const remembered = atom<unknown>('filters', null, { persist: 'plugin' })

// Keeps only well-formed entries; anything else in storage is ignored.
function entries(): Entry[] {
  const value = read(remembered)
  const result: Entry[] = []
  if (!Array.isArray(value)) return result
  for (const item of value) {
    if (!item || typeof item !== 'object' || typeof item.workspaceId !== 'string') continue
    const saved = item.filters
    if (!saved || typeof saved !== 'object') continue
    const filters: Record<string, string | boolean> = {}
    for (const field of FIELDS) if (typeof saved[field] === 'string') filters[field] = saved[field]
    if (typeof saved.ready === 'boolean') filters.ready = saved.ready
    result.push({ workspaceId: item.workspaceId, filters })
  }
  return result
}

const storedFilters = (workspaceId: string | null): Partial<Filters> =>
  entries().find(item => item.workspaceId === workspaceId)?.filters ?? {}

function remember(workspaceId: string, filters: Filters): void {
  set(remembered, [{ workspaceId, filters }, ...entries().filter(item => item.workspaceId !== workspaceId)].slice(0, MAX_BOARDS))
}

export function currentFilters(snapshot: TaskSnapshot, statuses: string[]): { filters: Filters; choices: Choices } {
  const choices = filterChoices(snapshot, statuses)
  return { choices, filters: resolveFilters({ ...NO_FILTERS, ...storedFilters(snapshot.workspaceId) }, choices) }
}

export function FiltersPanel({ snapshot, current: { filters, choices } }: { snapshot: TaskSnapshot; current: ReturnType<typeof currentFilters> }) {
  const active = activeFilters(filters)
  const change = (next: Filters) => snapshot.workspaceId !== null && remember(snapshot.workspaceId, next)
  if (!choices.fields.length && !choices.ready) return null
  return <Collapsible title="Filters" description={active ? `${active} active filter${active === 1 ? '' : 's'}` : 'No active filters'}>
    <Stack gap="sm">
      {choices.fields.map(({ field, title, options, hasNone }) => <Select key={field} label={title} value={filters[field]}
        options={[{ value: ALL, label: 'All' }, ...options, ...(hasNone ? [{ value: NONE, label: 'None' }] : [])]}
        onChange={value => change({ ...filters, [field]: value })} />)}
      {choices.ready ? <Checkbox label="Ready to start only" checked={filters.ready}
        onChange={ready => change({ ...filters, ready })} /> : null}
      {active ? <Button variant="ghost" onPress={() => change(NO_FILTERS)}>Clear filters</Button> : null}
    </Stack>
  </Collapsible>
}
