import {
  atom, Badge, Button, Collapsible, EmptyState, Heading, Input, List, ListItem,
  Markdown, Select, plugin, read, Row, set, Stack, Text, type PanelContext
} from 'orca'
import { agents, DISPATCH_UNAVAILABLE, hasLabel, sameBoard } from './actions'
import { currentFilters, FiltersPanel } from './filters-panel'
import { activeFilters, matchesFilters, visibleStatuses } from './filters'
import type { ActionInput, ActionPreview, BacklogTask, ProjectChoice, TaskSnapshot } from './protocol'

const snapshot = atom<TaskSnapshot | null>(null)
const search = atom('search', '', { persist: 'plugin' })
// Not remembered: the project to use depends on the ticket.
const pick = atom('')
// Values: current, all, none, project:<name>. Before version 2 the default was all.
const project = atom('project', 'current', { persist: 'plugin', version: 2, migrate: stored => typeof stored === 'string' && stored !== 'all' ? stored : 'current' })
const chosenAgent = atom('')
// Drawn on the ticket it belongs to: above a long list it would be out of sight.
type Feedback = { id: string } & (
  { kind: 'confirm'; preview: ActionPreview } | { kind: 'choose'; choice: ProjectChoice; input: ActionInput } | { kind: 'error'; title: string; message: string } | { kind: 'created' })
export const feedback = atom<Feedback | null>(null)
// Separate, so opening a task to read it keeps a confirmation that is waiting.
const openError = atom<{ id: string; message: string } | null>(null)
const busy = atom(false)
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
    // A focus change only moves the project filter: it keeps what is on screen. Ids repeat across boards,
    // so a result must not move to another board's ticket.
    if (!sameBoard(read(snapshot), value)) {
      if (read(feedback)?.kind !== 'created' || read(snapshot)?.workspaceId !== value.workspaceId) set(feedback, null)
      set(openError, null)
    }
    set(snapshot, value)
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
  set(openError, null)
  try { await plugin.request('tasks.open', { workspaceId, id }) }
  catch (error) { set(openError, { id, message: String(error) }) }
}

async function prepareAction(input: ActionInput) {
  const { id } = input
  const source = read(snapshot)
  set(busy, true)
  set(openError, null)
  set(feedback, null)
  // Ids repeat across boards: an answer for the board that was shown when the button was pressed is dropped.
  const moved = () => read(snapshot)?.workspaceId !== source?.workspaceId
  try {
    const preview = await plugin.request('tasks.prepare', input)
    if (moved()) return
    if (!sameBoard(read(snapshot), source)) throw new Error('The tasks changed. Try again.')
    if (preview.kind === 'choose') { set(pick, ''); set(feedback, { id, kind: 'choose', choice: preview, input }) }
    else set(feedback, { id, kind: 'confirm', preview })
  }
  catch (error) { if (!moved()) set(feedback, { id, kind: 'error', title: 'Could not prepare the action', message: String(error) }) }
  finally { set(busy, false) }
}
async function confirmAction(id: string, preview: ActionPreview) {
  if (read(busy)) return
  set(feedback, null)
  set(busy, true)
  const board = read(snapshot)?.workspaceId
  try {
    await plugin.request('tasks.confirm', { token: preview.token })
    if (read(snapshot)?.workspaceId === board) set(feedback, { id, kind: 'created' })
  } catch (error) { if (read(snapshot)?.workspaceId === board) set(feedback, { id, kind: 'error', title: 'Could not create it', message: String(error) }) }
  finally { set(busy, false) }
}

function TaskFeedback({ value }: { value: Feedback }) {
  if (value.kind === 'created') return <Text>Action created. The plugin did not change task status.</Text>
  if (value.kind === 'error') return <EmptyState title={value.title} description={value.message} />
  if (value.kind === 'choose') return <Stack gap="sm">
    <Heading>Choose a project</Heading>
    <Select label="Project to use" value={read(pick)} placeholder="Choose a project" disabled={read(busy)} onChange={choice => set(pick, choice)}
      options={value.choice.projects.map(item => ({ value: item.id, label: `${item.name} · ${item.path}` }))} />
    <Button disabled={!read(pick) || read(busy)} onPress={() => prepareAction({ ...value.input, projectId: read(pick) })}>Continue</Button>
    <Button variant="ghost" onPress={() => set(feedback, null)}>Cancel</Button>
  </Stack>
  return <Stack gap="sm">
    <Heading>Confirm task action</Heading>
    <Text>{value.preview.description}</Text>
    <Button disabled={read(busy)} onPress={() => confirmAction(value.id, value.preview)}>Confirm creation</Button>
    <Button variant="ghost" onPress={() => set(feedback, null)}>Cancel</Button>
  </Stack>
}

function matches(task: BacklogTask, query: string): boolean {
  return [task.id, task.title, ...task.labels].some(value => value.toLowerCase().includes(query))
}

export default function Panel() {
  const value = read(snapshot)
  const query = read(search).trim().toLowerCase()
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
  const result = read(feedback)
  const failedOpen = read(openError)
  const names = value.projects
  const focus = names?.find(name => name === value.focusedProject) ?? null
  const projects = names ? [
    { value: 'current', label: focus ? `Current workspace (${focus})` : 'Current workspace' },
    { value: 'all', label: 'All projects' },
    ...names.map(name => ({ value: `project:${name}`, label: name })),
    { value: 'none', label: 'No project' }
  ] : []
  // A remembered project that is gone must not hide every ticket.
  const chosen = projects.some(option => option.value === read(project)) ? read(project) : 'current'
  const wanted = chosen === 'current' ? focus : chosen.startsWith('project:') ? chosen.slice('project:'.length) : null
  const inProject = (task: BacklogTask) => chosen === 'none' ? !names!.some(name => hasLabel(task.labels, name)) : wanted === null || hasLabel(task.labels, wanted)
  const filtered = chosen === 'none' || wanted !== null
  const statuses = visibleStatuses(value)
  const current = currentFilters(value, statuses)
  const narrowed = Boolean(query) || activeFilters(current.filters) > 0
  const tasks = value.tasks.filter(task => !task.archived && statuses.includes(task.status) && inProject(task) && matches(task, query) && matchesFilters(task, current.filters))
  return <Stack gap="md">
    <Heading>Backlog.md</Heading>
    <Input key="search" label="Search tasks" type="search" placeholder="Search id, title or label"
      value={read(search)} onChange={text => set(search, text)} />
    {projects.length ? <Select label="Project" value={chosen} options={projects}
      disabled={read(busy)} onChange={value => set(project, value)} /> : null}
    <Select label="Agent" value={agent} options={availableAgents.map(value => ({ value, label: value }))}
      disabled={read(busy)} onChange={value => { set(chosenAgent, value); set(feedback, null) }} />
    {!availableAgents.length ? <Text>No accepted agents in the Agents setting.</Text> : null}
    {value.settings?.startCommand.trim() ? <Text muted>{DISPATCH_UNAVAILABLE}</Text> : null}
    <FiltersPanel snapshot={value} current={current} />
    {query ? <Button variant="ghost" onPress={() => set(search, '')}>Clear search</Button> : null}
    {!tasks.length ? <EmptyState title={narrowed || filtered ? 'No matching tasks' : 'No tasks to show'}
      description={narrowed ? `Try another search${filtered ? ', choose another project' : ''} or clear the filters.` : filtered ? 'Choose another project.' : value.showDone === true ? `This ${value.projects ? 'board' : 'workspace'} has no active tasks.` : 'Tasks in the last status are hidden unless Show done is enabled.'} /> : null}
    {statuses.map(status => {
      const items = tasks.filter(task => task.status === status)
      return <Collapsible key={status} title={status} description={`${items.length} tasks`} defaultOpen>
        <List label={`${status} tasks`}>
          {items.map(task => <ListItem key={task.id} title={`${task.id} · ${task.title}`}
            >
            <Row gap="xs" wrap>
              {task.labels.map(label => <Badge key={label}>{label}</Badge>)}
              {task.priority ? <Badge tone="accent">{task.priority}</Badge> : null}
              <Text muted size="xs">{`${task.acceptanceCriteriaCompleted ?? 0}/${task.acceptanceCriteriaCount ?? 0} criteria`}</Text>
            </Row>
            <Row gap="xs" wrap>
              <Button disabled={!value.workspaceId} onPress={() => openTask(value.workspaceId!, task.id)}>{`Open task · ${task.id}`}</Button>
              <Button disabled={!value.workspaceId || !agent || read(busy)}
                onPress={() => prepareAction({ workspaceId: value.workspaceId!, id: task.id, agent, action: 'start' })}>{`Start in worktree · ${task.id}`}</Button>
              <Button disabled={!value.workspaceId || !agent || read(busy) || Boolean(value.settings?.startCommand.trim())}
                onPress={() => prepareAction({ workspaceId: value.workspaceId!, id: task.id, agent, action: 'dispatch' })}>{`Dispatch worker · ${task.id}`}</Button>
            </Row>
            {failedOpen?.id === task.id ? <EmptyState title="Could not open task" description={failedOpen.message} /> : null}
            {result?.id === task.id ? <TaskFeedback value={result} /> : null}
          </ListItem>)}
        </List>
      </Collapsible>
    })}
  </Stack>
}
