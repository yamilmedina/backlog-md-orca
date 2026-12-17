import { assert, hostError, mockHost, mount, stored, test } from 'orca/testing'
import { setTimeout as delay } from 'node:timers/promises'
import * as panel from './panel'
import { ready, states } from './panel-data'
import type { TaskSnapshot } from './protocol'

async function draw(snapshot: TaskSnapshot = ready) {
  return mount(panel, { host: mockHost({ requests: { 'tasks.get': snapshot, 'tasks.open': { opened: true } } }) })
}

async function clean(view: Awaited<ReturnType<typeof draw>>) {
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
}

test('groups follow snapshot order, hide the last status by default and show task metadata', async () => {
  const view = await draw()
  assert.deepEqual(view.findAll({ type: 'Collapsible' }).filter(item => item.label !== 'Filters').map(item => item.label), ['Queued', 'In Review'])
  assert.deepEqual(view.findAll({ type: 'ListItem' }).map(item => item.label), ['TASK-001 · Build the list', 'TASK-002 · Polish keyboard navigation'])
  assert.ok(view.find({ type: 'Badge', text: 'accessibility' }))
  assert.ok(view.find({ type: 'Badge', text: 'high' }))
  assert.ok(view.find({ type: 'Text', text: '2/4 criteria' }))
  await view.toggle({ type: 'Collapsible', label: 'Queued' })
  assert.equal(view.find({ type: 'ListItem', label: /TASK-001/ }), null)
  await view.toggle({ type: 'Collapsible', label: 'Queued' })
  assert.ok(view.find({ type: 'ListItem', label: /TASK-001/ }))
  await clean(view)
})

test('showDone explicitly true reveals the configured last status and updates from events', async () => {
  const view = await draw({ ...ready, showDone: true })
  assert.deepEqual(view.findAll({ type: 'Collapsible' }).filter(item => item.label !== 'Filters').map(item => item.label), ready.statuses)
  assert.ok(view.find({ type: 'ListItem', label: /TASK-003/ }))
  await view.post('tasks.changed', { ...ready, showDone: false })
  assert.equal(view.find({ type: 'ListItem', label: /TASK-003/ }), null)
  await clean(view)
})

test('search filters id, title and labels locally, ignores case and clears', async () => {
  const view = await draw()
  const before = view.host.callsOf('plugin.request').length
  for (const query of [' task-002 ', 'KEYBOARD', 'AccessiBility']) {
    await view.type({ label: 'Search tasks' }, query, { replace: true })
    assert.deepEqual(view.findAll({ type: 'ListItem' }).map(item => item.label), ['TASK-002 · Polish keyboard navigation'])
  }
  await view.type({ label: 'Search tasks' }, 'not a task', { replace: true })
  assert.ok(view.find({ type: 'EmptyState', label: 'No matching tasks' }))
  await view.press({ type: 'Button', text: 'Clear search' })
  assert.equal(view.findAll({ type: 'ListItem' }).length, 2)
  assert.equal(view.host.callsOf('plugin.request').length, before)
  await clean(view)
})

test('pressing a task asks the worker to open it in the snapshot workspace', async () => {
  const view = await draw()
  await view.press({ type: 'Button', text: 'Open task · TASK-002' })
  assert.deepEqual(view.host.callsOf('plugin.request').at(-1), { name: 'tasks.open', input: { workspaceId: 'demo', id: 'TASK-002' } })
  await clean(view)
})

for (const [name, snapshot] of Object.entries(states)) {
  test(`renders ${name} and preserves the snapshot message`, async () => {
    const view = await draw(snapshot)
    assert.ok(view.find({ type: 'EmptyState' }))
    assert.match(view.find({ type: 'EmptyState' })!.text, new RegExp(snapshot.message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.equal(view.findAll({ type: 'ListItem' }).length, 0)
    if (name === 'cliMissing') assert.ok(view.find({ type: 'Markdown' }))
    await clean(view)
  })
}

test('renders an empty task list and receives replacement tasks', async () => {
  const view = await draw({ ...ready, tasks: [] })
  assert.ok(view.find({ type: 'EmptyState', label: 'No tasks to show' }))
  await view.post('tasks.changed', ready)
  assert.equal(view.findAll({ type: 'ListItem' }).length, 2)
  await clean(view)
})

test('shows a failed open without losing the task list', async () => {
  const view = await mount(panel, { host: mockHost({ requests: {
    'tasks.get': ready, 'tasks.open': () => { throw hostError('action_failed', 'Task file is missing.') }
  } }) })
  await view.press({ type: 'Button', text: 'Open task · TASK-001' })
  assert.ok(view.find({ type: 'EmptyState', label: 'Could not open task' }))
  assert.equal(view.findAll({ type: 'ListItem' }).length, 2)
  await clean(view)
})

test('reports initial request failures', async () => {
  const view = await mount(panel, { host: mockHost({ requests: {
    'tasks.get': () => { throw hostError('action_failed', 'Worker unavailable.') }
  } }) })
  assert.ok(view.find({ type: 'EmptyState', label: 'Could not read tasks' }))
  await clean(view)
})

for (const action of ['Start in worktree', 'Dispatch worker']) {
  test(`${action} previews first, cancels and creates only after confirmation`, async () => {
    const host = mockHost({ requests: {
      'tasks.get': ready,
      'tasks.prepare': { kind: 'preview', token: 'reviewed', description: 'workspace.create\n{"name":"task-001","agent":"codex"}' },
      'tasks.confirm': { created: true }
    } })
    const view = await mount(panel, { host })
    await view.select({ label: 'Agent' }, 'codex')
    await view.press({ type: 'Button', text: `${action} · TASK-001` })
    assert.ok(view.find({ type: 'Heading', text: 'Confirm task action' }))
    assert.ok(view.find({ type: 'Text', text: /workspace.create/ }))
    assert.equal(host.callsOf('plugin.request').filter(call => (call as { name: string }).name === 'tasks.confirm').length, 0)
    assert.equal(host.callsOf('workspace.create').length, 0)
    assert.equal(host.callsOf('terminal.create').length, 0)
    await view.press({ text: 'Cancel' })
    assert.equal(view.find({ text: 'Confirm creation' }), null)
    await view.press({ text: `${action} · TASK-001` })
    await view.press({ text: 'Confirm creation' })
    assert.deepEqual(host.callsOf('plugin.request').at(-1), { name: 'tasks.confirm', input: { token: 'reviewed' } })
    await clean(view)
  })
}

test('custom commands disable Dispatch and explain why', async () => {
  const view = await draw({ ...ready, settings: { boardPath: '', backlogPath: '', counterStatus: '', showDone: false, startCommand: 'make task ID={id}', dispatchPrompt: '', agents: 'codex,unknown,$(bad)' } })
  assert.ok(view.find({ type: 'Text', text: /Dispatch needs an empty Start command/ }))
  assert.equal(view.find({ type: 'Button', text: 'Dispatch worker · TASK-001' })?.disabled, true)
  await clean(view)
})

test('snapshot updates remove pending confirmation', async () => {
  const view = await mount(panel, { host: mockHost({ requests: { 'tasks.get': ready, 'tasks.prepare': { kind: 'preview', token: 'stale', description: 'workspace.create' } } }) })
  await view.press({ text: 'Start in worktree · TASK-001' })
  await view.post('tasks.changed', { ...ready, workspaceId: 'different' })
  assert.equal(view.find({ text: 'Confirm creation' }), null)
  await clean(view)
})

test('feedback appears on the ticket whose button was pressed', async () => {
  let refuse = false
  const view = await mount(panel, { host: mockHost({ requests: {
    'tasks.get': ready,
    'tasks.prepare': () => {
      if (refuse) throw hostError('action_failed', 'No label is mapped.')
      return { kind: 'preview', token: 'reviewed', description: 'workspace.create' }
    },
    'tasks.confirm': { created: true }
  } }) })
  const row = (id: string) => view.find({ type: 'ListItem', label: new RegExp(id) })!.text
  await view.press({ text: 'Start in worktree · TASK-002' })
  assert.match(row('TASK-002'), /workspace\.create[^]*Confirm creation/)
  assert.equal(/Confirm creation/.test(row('TASK-001')), false)
  await view.press({ text: 'Confirm creation' })
  assert.match(row('TASK-002'), /Action created/)
  refuse = true
  await view.press({ text: 'Dispatch worker · TASK-001' })
  assert.match(row('TASK-001'), /No label is mapped/)
  assert.ok(view.find({ type: 'EmptyState', label: 'Could not prepare the action' }))
  assert.equal(/Action created|No label/.test(row('TASK-002')), false)
  await clean(view)
})

const sharedSettings = { boardPath: '~/notes', backlogPath: '', counterStatus: '', showDone: false, startCommand: '', dispatchPrompt: '', agents: 'codex' }
const choose = { kind: 'choose' as const, projects: [
  { id: 'p-1', name: 'web-app', path: '/code/web-app' }, { id: 'p-2', name: 'web-app', path: '/other/web-app' }, { id: 'p-3', name: 'api-server', path: '/code/api-server' }] }

test('a ticket that needs a project asks on its own row, continues with the choice and can be cancelled', async () => {
  const host = mockHost({ requests: {
    'tasks.get': { ...ready, workspaceId: '~/notes', settings: sharedSettings },
    'tasks.prepare': (input: { projectId?: string }) => input.projectId ? { kind: 'preview' as const, token: 'reviewed', description: 'Project: "web-app"\nworkspace.create' } : choose,
    'tasks.confirm': { created: true }
  } })
  const view = await mount(panel, { host })
  const row = (id: string) => view.find({ type: 'ListItem', label: new RegExp(id) })!.text
  const prepares = () => host.callsOf('plugin.request').filter(call => (call as { name: string }).name === 'tasks.prepare') as { input: Record<string, unknown> }[]
  await view.press({ text: 'Start in worktree · TASK-002' })
  assert.match(row('TASK-002'), /Choose a project/)
  assert.equal(/Choose a project/.test(row('TASK-001')), false)
  assert.ok(!view.valueOf({ type: 'Select', label: 'Project to use' }))
  assert.deepEqual((view.find({ type: 'Select', label: 'Project to use' })!.props.options as { label: string }[]).map(option => option.label), ['web-app · /code/web-app', 'web-app · /other/web-app', 'api-server · /code/api-server'])
  assert.equal(view.find({ type: 'Button', text: 'Continue' })?.disabled, true)
  await view.press({ text: 'Cancel' })
  assert.equal(view.find({ type: 'Select', label: 'Project to use' }), null)
  // The choice is not remembered: asking again starts with nothing selected.
  await view.press({ text: 'Dispatch worker · TASK-002' })
  assert.ok(!view.valueOf({ type: 'Select', label: 'Project to use' }))
  await view.select({ label: 'Project to use' }, 'p-2')
  await view.press({ text: 'Continue' })
  assert.deepEqual(prepares().at(-1)!.input, { workspaceId: '~/notes', id: 'TASK-002', agent: 'codex', action: 'dispatch', projectId: 'p-2' })
  assert.match(row('TASK-002'), /Confirm task action/)
  await view.press({ text: 'Confirm creation' })
  assert.match(row('TASK-002'), /Action created/)
  await view.press({ text: 'Start in worktree · TASK-002' })
  assert.ok(!view.valueOf({ type: 'Select', label: 'Project to use' }))
  await clean(view)
})

const board: TaskSnapshot = { ...ready, workspaceId: '~/notes', settings: sharedSettings, projects: ['api-server', 'web-app'], focusedProject: 'web-app', tasks: [
  { id: 'TASK-1', title: 'Web', status: 'Queued', labels: ['Web-App'] },
  { id: 'TASK-2', title: 'Both', status: 'Queued', labels: ['web-app ', 'api-server'] },
  { id: 'TASK-3', title: 'Other', status: 'Queued', labels: ['docs'] },
  { id: 'TASK-4', title: 'Api', status: 'In Review', labels: ['API-SERVER'] }
] }
const idsOf = (view: Awaited<ReturnType<typeof draw>>) => view.findAll({ type: 'ListItem' }).map(item => item.label!.split(' ')[0])

test('the project filter starts at the current workspace and follows it, showing a ticket under each of its projects', async () => {
  const view = await draw(board)
  assert.equal(view.valueOf({ type: 'Select', label: 'Project' }), 'current')
  assert.deepEqual((view.find({ type: 'Select', label: 'Project' })!.props.options as { label: string }[]).map(option => option.label),
    ['Current workspace (web-app)', 'All projects', 'api-server', 'web-app', 'No project'])
  assert.deepEqual(idsOf(view), ['TASK-1', 'TASK-2'])
  await view.post('tasks.changed', { ...board, focusedProject: 'api-server' })
  assert.deepEqual(idsOf(view), ['TASK-2', 'TASK-4'])
  // A project with no tickets, or none at all, must not leave an empty list.
  for (const focusedProject of ['site', null]) {
    await view.post('tasks.changed', { ...board, focusedProject })
    assert.equal(idsOf(view).length, 4)
  }
  assert.deepEqual((view.find({ type: 'Select', label: 'Project' })!.props.options as { label: string }[])[0].label, 'Current workspace')
  await clean(view)
})

test('a chosen project is remembered across workspace switches until Current workspace is chosen again', async () => {
  const view = await draw(board)
  await view.select({ label: 'Project' }, 'project:api-server')
  assert.equal(view.persisted.plugin.project, 'project:api-server')
  await view.post('tasks.changed', { ...board, focusedProject: 'web-app' })
  assert.deepEqual(idsOf(view), ['TASK-2', 'TASK-4'])
  await view.select({ label: 'Project' }, 'none')
  assert.deepEqual(idsOf(view), ['TASK-3'])
  await view.select({ label: 'Project' }, 'all')
  assert.equal(idsOf(view).length, 4)
  assert.equal(view.persisted.plugin.project, 'all')
  await view.select({ label: 'Project' }, 'current')
  assert.deepEqual(idsOf(view), ['TASK-1', 'TASK-2'])
  await clean(view)
})

test('stored filter values: the old default all starts at Current workspace, other choices stay, a gone project is Current workspace', async () => {
  for (const [persisted, expected] of [
    ['all', ['TASK-1', 'TASK-2']], ['none', ['TASK-3']], ['project:api-server', ['TASK-2', 'TASK-4']],
    ['project:gone', ['TASK-1', 'TASK-2']], [stored('all', 2), ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4']]
  ] as const) {
    const view = await mount(panel, { host: mockHost({ requests: { 'tasks.get': board } }), persisted: { plugin: { project: persisted } } })
    assert.deepEqual(idsOf(view), expected)
    await clean(view)
  }
})

test('the project filter is absent when the worker sends no projects', async () => {
  const { projects: _projects, focusedProject: _focused, ...withoutProjects } = board
  for (const snapshot of [withoutProjects, ready]) {
    const view = await mount(panel, { host: mockHost({ requests: { 'tasks.get': snapshot } }), persisted: { plugin: { project: 'none' } } })
    assert.equal(view.find({ type: 'Select', label: 'Project' }), null)
    assert.equal(view.findAll({ type: 'ListItem' }).length, snapshot.tasks.filter(task => task.status !== 'Finished' && task.status !== 'Done').length)
    await clean(view)
  }
})

test('a focus change keeps a pending confirmation, a change to the tasks removes it', async () => {
  const view = await mount(panel, { host: mockHost({ requests: {
    'tasks.get': board, 'tasks.prepare': { kind: 'preview', token: 'reviewed', description: 'workspace.create' }
  } }) })
  const row = (id: string) => view.find({ type: 'ListItem', label: new RegExp(id) })!.text
  await view.press({ text: 'Start in worktree · TASK-2' })
  await view.post('tasks.changed', { ...board, focusedProject: 'api-server', projects: ['api-server', 'web-app', 'site'] })
  assert.match(row('TASK-2'), /Confirm creation/)
  await view.post('tasks.changed', { ...board, tasks: board.tasks.map(task => ({ ...task, title: 'Changed' })) })
  assert.equal(view.find({ text: 'Confirm creation' }), null)
  await clean(view)
})

test('opening a task keeps a pending confirmation, whether or not it opens', async () => {
  let fail = false
  const view = await mount(panel, { host: mockHost({ requests: {
    'tasks.get': ready, 'tasks.prepare': { kind: 'preview', token: 'reviewed', description: 'workspace.create' },
    'tasks.open': () => { if (fail) throw hostError('action_failed', 'Task file is missing.'); return { opened: true } }
  } }) })
  const row = (id: string) => view.find({ type: 'ListItem', label: new RegExp(id) })!.text
  await view.press({ text: 'Start in worktree · TASK-001' })
  await view.press({ text: 'Open task · TASK-001' })
  assert.match(row('TASK-001'), /Confirm creation/)
  fail = true
  await view.press({ text: 'Open task · TASK-002' })
  assert.match(row('TASK-001'), /Confirm creation/)
  assert.match(row('TASK-002'), /Task file is missing/)
  await clean(view)
})

test('a created message stays through board updates but not on another board with the same id', async () => {
  const view = await mount(panel, { host: mockHost({ requests: {
    'tasks.get': ready, 'tasks.prepare': { kind: 'preview', token: 'reviewed', description: 'workspace.create' }, 'tasks.confirm': { created: true }
  } }) })
  await view.press({ text: 'Start in worktree · TASK-001' })
  await view.press({ text: 'Confirm creation' })
  await view.post('tasks.changed', { ...ready })
  assert.ok(view.find({ type: 'Text', text: /Action created/ }))
  await view.post('tasks.changed', { ...ready, workspaceId: 'other' })
  assert.equal(view.find({ type: 'Text', text: /Action created/ }), null)
  await clean(view)
})

test('a result that arrives after a board switch is not drawn on the new board', async () => {
  let fail = false
  let release = () => {}
  const view = await mount(panel, { host: mockHost({ requests: {
    'tasks.get': ready, 'tasks.prepare': { kind: 'preview', token: 'reviewed', description: 'workspace.create' },
    'tasks.confirm': async () => {
      await new Promise<void>(resolve => { release = resolve })
      if (fail) throw hostError('action_failed', 'Late failure.')
      return { created: true }
    }
  } }) })
  for (const outcome of ['created', 'failed']) {
    fail = outcome === 'failed'
    await view.post('tasks.changed', ready)
    await view.press({ text: 'Start in worktree · TASK-001' })
    // The board changes while the confirmation is still running, then the answer arrives.
    const confirming = view.press({ text: 'Confirm creation' })
    await delay(20)
    const switching = view.post('tasks.changed', { ...ready, workspaceId: 'other' })
    await delay(20)
    release()
    await Promise.all([confirming, switching])
    assert.equal(view.find({ type: 'Text', text: /Action created/ }), null)
    assert.equal(view.find({ type: 'EmptyState', label: 'Could not create it' }), null)
  }
  await clean(view)
})

test('project, filters and search combine on a shared board, and the empty list says what to change', async () => {
  const tasks = board.tasks.map((task, index) => ({ ...task, priority: index === 1 ? 'high' : 'low' }))
  const view = await draw({ ...board, tasks })
  await view.toggle({ type: 'Collapsible', label: 'Filters' })
  await view.select({ label: 'Priority' }, 'v:high')
  assert.deepEqual(idsOf(view), ['TASK-2'])
  await view.select({ label: 'Priority' }, 'v:low')
  assert.deepEqual(idsOf(view), ['TASK-1'])
  // Following the focus keeps the filters.
  await view.post('tasks.changed', { ...board, tasks, focusedProject: 'api-server' })
  assert.deepEqual(idsOf(view), ['TASK-4'])
  await view.select({ label: 'Project' }, 'none')
  assert.deepEqual(idsOf(view), ['TASK-3'])
  await view.select({ label: 'Priority' }, 'v:high')
  assert.deepEqual(idsOf(view), [])
  assert.match(String(view.find({ type: 'EmptyState', label: 'No matching tasks' })!.props.description), /another project or clear the filters/)
  await clean(view)
})
