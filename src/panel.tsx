import {
  atom, Badge, Button, Collapsible, EmptyState, Heading, Input, List, ListItem,
  Markdown, Select, plugin, read, Row, set, Stack, Text, type PanelContext
} from 'orca'
import { agents, DISPATCH_UNAVAILABLE } from './actions'
import { currentFilters, FiltersPanel } from './filters-panel'
import { activeFilters, matchesFilters } from './filters'
import { chooseSection, PAGE, sectionOpen, sectionState, showMore } from './sections'
import type { ActionPreview, BacklogTask, TaskSnapshot } from './protocol'

const snapshot = atom<TaskSnapshot | null>(null)
const search = atom('search', '', { persist: 'plugin' })
const openError = atom('')
const chosenAgent = atom('')
export const confirmation = atom<ActionPreview | null>(null)
const busy = atom(false)
const actionMessage = atom('')
const titles: Record<TaskSnapshot['state'], string> = {
  loading: 'Loading Backlog.md…', ready: 'Backlog.md',
  'no-workspace': 'No workspace selected', 'no-backlog': 'No Backlog.md found',
  'cli-missing': 'Backlog CLI not found', 'cli-error': 'Could not read tasks',
  'schema-error': 'Unsupported Backlog response'
}

export function setup(ctx: PanelContext): void {
  let receivedUpdate = false
  ctx.subscriptions.push(plugin.on('tasks.changed', value => {
    receivedUpdate = true
    set(snapshot, value)
    set(openError, '')
    set(confirmation, null)
  }))
  // A watch update can arrive before the initial request resolves; keep the newer value.
  void plugin.request('tasks.get').then(value => {
    if (!ctx.signal.aborted && !receivedUpdate) set(snapshot, value)
  }).catch(error => {
    if (!ctx.signal.aborted && !receivedUpdate) set(snapshot, {
      state: 'cli-error', workspaceId: null, tasks: [], statuses: [], message: String(error)
    })
  })
}

async function openTask(workspaceId: string, id: string): Promise<void> {
  set(openError, '')
  try { await plugin.request('tasks.open', { workspaceId, id }) }
  catch (error) { set(openError, String(error)) }
}

async function prepareAction(workspaceId: string, id: string, agent: string, action: 'start' | 'dispatch') {
  const source = read(snapshot)
  set(busy, true)
  set(openError, '')
  set(actionMessage, '')
  set(confirmation, null)
  try {
    const preview = await plugin.request('tasks.prepare', { workspaceId, id, agent, action })
    if (read(snapshot) === source) set(confirmation, preview)
  }
  catch (error) { set(openError, String(error)) }
  finally { set(busy, false) }
}
async function confirmAction() {
  const preview = read(confirmation)
  if (!preview || read(busy)) return
  set(confirmation, null)
  set(busy, true)
  try {
    await plugin.request('tasks.confirm', { token: preview.token })
    set(actionMessage, 'Action created. The plugin did not change task status.')
  } catch (error) { set(openError, String(error)) }
  finally { set(busy, false) }
}

function matches(task: BacklogTask, query: string): boolean {
  return [task.id, task.title, ...task.labels].some(value => value.toLowerCase().includes(query))
}

export default function Panel() {
  const value = read(snapshot)
  const query = read(search).trim().toLowerCase()
  const error = read(openError)
  if (!value || value.state !== 'ready') {
    const state = value?.state || 'loading'
    return <Stack gap="md">
      <Heading>Backlog.md</Heading>
      <EmptyState title={titles[state]} description={value?.message || 'Waiting for the task snapshot.'} />
      {state === 'cli-missing' ? <Markdown content="Install the Backlog.md CLI, or set **backlogPath** to the absolute path of an installed executable in the plugin settings." /> : null}
    </Stack>
  }
  const availableAgents = agents(value.settings?.agents ?? 'claude,codex')
  const agent = availableAgents.includes(read(chosenAgent)) ? read(chosenAgent) : availableAgents[0] ?? ''
  const preview = read(confirmation)
  const statuses = value.statuses
  const current = currentFilters(value)
  const { filters } = current
  const narrowed = Boolean(query) || activeFilters(filters) > 0
  const tasks = value.tasks.filter(task => !task.archived && statuses.includes(task.status) && matches(task, query) && matchesFilters(task, filters))
  return <Stack gap="md">
    <Heading>Backlog.md</Heading>
    <Input key="search" label="Search tasks" type="search" placeholder="Search id, title or label"
      value={read(search)} onChange={text => set(search, text)} />
    <Select label="Agent" value={agent} options={availableAgents.map(value => ({ value, label: value }))}
      disabled={read(busy)} onChange={value => { set(chosenAgent, value); set(confirmation, null) }} />
    {!availableAgents.length ? <Text>No accepted agents in the Agents setting.</Text> : null}
    {value.settings?.startCommand.trim() ? <Text muted>{DISPATCH_UNAVAILABLE}</Text> : null}
    {preview ? <Stack gap="sm">
      <Heading>Confirm task action</Heading>
      <Text>{preview.description}</Text>
      <Button disabled={read(busy)} onPress={confirmAction}>Confirm creation</Button>
      <Button variant="ghost" onPress={() => set(confirmation, null)}>Cancel</Button>
    </Stack> : null}
    {read(actionMessage) ? <Text>{read(actionMessage)}</Text> : null}
    <FiltersPanel snapshot={value} current={current} />
    {query ? <Button variant="ghost" onPress={() => set(search, '')}>Clear search</Button> : null}
    {error ? <EmptyState title="Could not open task" description={error} /> : null}
    {!tasks.length ? <EmptyState title={narrowed ? 'No matching tasks' : 'No tasks to show'}
      description={narrowed ? 'Try another search or clear the filters.' : 'This workspace has no active tasks.'} /> : null}
    {statuses.map((status, index) => {
      const items = tasks.filter(task => task.status === status)
      const sections = sectionState(value.workspaceId)
      const open = sectionOpen({ index, total: statuses.length, showDone: value.showDone === true, active: narrowed,
        matches: items.length, chosen: sections.open[status] })
      // Rows of a closed section are never built: Orca refuses a tree above 5000 nodes.
      const shown = open ? items.slice(0, PAGE + (sections.extra[status] ?? 0)) : []
      return <Collapsible key={status} title={status} description={`${items.length} tasks`} open={open}
        onChange={next => chooseSection(value.workspaceId, status, next)}>
        <List label={`${status} tasks`}>
          {shown.map(task => <ListItem key={task.id} title={`${task.id} · ${task.title}`}
            >
            <Row gap="xs" wrap>
              {task.labels.map(label => <Badge key={label}>{label}</Badge>)}
              {task.priority ? <Badge tone="accent">{task.priority}</Badge> : null}
              <Text muted size="xs">{`${task.acceptanceCriteriaCompleted ?? 0}/${task.acceptanceCriteriaCount ?? 0} criteria`}</Text>
            </Row>
            <Row gap="xs" wrap>
              <Button disabled={!value.workspaceId} onPress={() => openTask(value.workspaceId!, task.id)}>{`Open task · ${task.id}`}</Button>
              <Button disabled={!value.workspaceId || !agent || read(busy)}
                onPress={() => prepareAction(value.workspaceId!, task.id, agent, 'start')}>{`Start in worktree · ${task.id}`}</Button>
              <Button disabled={!value.workspaceId || !agent || read(busy) || Boolean(value.settings?.startCommand.trim())}
                onPress={() => prepareAction(value.workspaceId!, task.id, agent, 'dispatch')}>{`Dispatch worker · ${task.id}`}</Button>
            </Row>
          </ListItem>)}
        </List>
        {shown.length < items.length && open ? <Button variant="ghost" onPress={() => showMore(value.workspaceId, status)}>
          {`Show ${Math.min(PAGE, items.length - shown.length)} more · ${status}`}</Button> : null}
      </Collapsible>
    })}
  </Stack>
}
