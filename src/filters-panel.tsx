import { atom, Button, Checkbox, Collapsible, read, Select, set, Stack } from 'orca'
import {
  activeFilters, ALL, filterChoices, FIELDS, NO_FILTERS, NONE, resolveFilters, type Choices, type Filters
} from './filters'
import type { TaskSnapshot } from './protocol'

// Remembered together with the board they were set on: milestone ids repeat across boards.
const remembered = atom<unknown>('filters', null, { persist: 'plugin' })

function storedFilters(workspaceId: string | null): Partial<Filters> {
  const value = read(remembered) as { workspaceId?: unknown; filters?: Record<string, unknown> } | null
  const saved = value && typeof value === 'object' && value.workspaceId === workspaceId ? value.filters : undefined
  const result: Record<string, string | boolean> = {}
  if (saved && typeof saved === 'object') {
    for (const field of FIELDS) if (typeof saved[field] === 'string') result[field] = saved[field] as string
    if (typeof saved.ready === 'boolean') result.ready = saved.ready
  }
  return result
}

export function currentFilters(snapshot: TaskSnapshot, statuses: string[]): { filters: Filters; choices: Choices } {
  const choices = filterChoices(snapshot, statuses)
  return { choices, filters: resolveFilters({ ...NO_FILTERS, ...storedFilters(snapshot.workspaceId) }, choices) }
}

export function FiltersPanel({ snapshot, current: { filters, choices } }: { snapshot: TaskSnapshot; current: ReturnType<typeof currentFilters> }) {
  const active = activeFilters(filters)
  const change = (next: Filters) => set(remembered, { workspaceId: snapshot.workspaceId, filters: next })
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
