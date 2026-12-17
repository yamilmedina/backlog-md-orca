import { assert, hostError, mockHost, mount, test } from 'orca/testing'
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
  assert.deepEqual(view.findAll({ type: 'Collapsible' }).map(item => item.label), ['Queued', 'In Review'])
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
  assert.deepEqual(view.findAll({ type: 'Collapsible' }).map(item => item.label), ready.statuses)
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
      'tasks.prepare': { token: 'reviewed', description: 'workspace.create\n{"name":"task-001","agent":"codex"}' },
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
  const view = await draw({ ...ready, settings: { boardPath: '', labelProjects: '', backlogPath: '', counterStatus: '', showDone: false, startCommand: 'make task ID={id}', dispatchPrompt: '', agents: 'codex,unknown,$(bad)' } })
  assert.ok(view.find({ type: 'Text', text: /Dispatch needs an empty Start command/ }))
  assert.equal(view.find({ type: 'Button', text: 'Dispatch worker · TASK-001' })?.disabled, true)
  await clean(view)
})

test('snapshot updates remove pending confirmation', async () => {
  const view = await mount(panel, { host: mockHost({ requests: { 'tasks.get': ready, 'tasks.prepare': { token: 'stale', description: 'workspace.create' } } }) })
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
      return { token: 'reviewed', description: 'workspace.create' }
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

const shared: TaskSnapshot = { ...ready, settings: {
  boardPath: '~/notes', labelProjects: 'ios=ios-app, web=web-app, site=web-app', backlogPath: '', counterStatus: '',
  showDone: false, startCommand: '', dispatchPrompt: '', agents: 'codex'
}, tasks: [
  { id: 'TASK-1', title: 'Web', status: 'Queued', labels: ['Web'] },
  { id: 'TASK-2', title: 'Both', status: 'Queued', labels: ['web', 'ios'] },
  { id: 'TASK-3', title: 'Other', status: 'Queued', labels: ['docs'] },
  { id: 'TASK-4', title: 'Site', status: 'In Review', labels: ['site'] }
] }

test('a shared board filters by the project Start would use and remembers the choice', async () => {
  const view = await draw(shared)
  const ids = () => view.findAll({ type: 'ListItem' }).map(item => item.label!.split(' ')[0])
  assert.deepEqual(ids(), ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-4'])
  await view.select({ label: 'Project' }, 'project:web-app')
  assert.deepEqual(ids(), ['TASK-1', 'TASK-4'])
  await view.select({ label: 'Project' }, 'project:ios-app')
  assert.deepEqual(ids(), ['TASK-2'])
  await view.type({ label: 'Search tasks' }, 'site', { replace: true })
  assert.ok(view.find({ type: 'EmptyState', label: 'No matching tasks' }))
  await view.press({ text: 'Clear search' })
  await view.select({ label: 'Project' }, 'none')
  assert.deepEqual(ids(), ['TASK-3'])
  assert.equal(view.persisted.plugin.project, 'none')
  await view.select({ label: 'Project' }, 'all')
  assert.equal(ids().length, 4)
  await clean(view)
})

test('the project filter is absent without a usable map and ignores a project that is gone', async () => {
  for (const settings of [{ ...shared.settings!, boardPath: '' }, { ...shared.settings!, labelProjects: '' }, { ...shared.settings!, labelProjects: 'web' }]) {
    const view = await mount(panel, { host: mockHost({ requests: { 'tasks.get': { ...shared, settings } } }), persisted: { plugin: { project: 'project:web-app' } } })
    assert.equal(view.find({ type: 'Select', label: 'Project' }), null)
    assert.equal(view.findAll({ type: 'ListItem' }).length, 4)
    await clean(view)
  }
  const view = await mount(panel, { host: mockHost({ requests: { 'tasks.get': shared } }), persisted: { plugin: { project: 'project:gone' } } })
  assert.equal(view.findAll({ type: 'ListItem' }).length, 4)
  await clean(view)
})

test('opening a task keeps a pending confirmation, whether or not it opens', async () => {
  let fail = false
  const view = await mount(panel, { host: mockHost({ requests: {
    'tasks.get': ready, 'tasks.prepare': { token: 'reviewed', description: 'workspace.create' },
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
    'tasks.get': ready, 'tasks.prepare': { token: 'reviewed', description: 'workspace.create' }, 'tasks.confirm': { created: true }
  } }) })
  await view.press({ text: 'Start in worktree · TASK-001' })
  await view.press({ text: 'Confirm creation' })
  await view.post('tasks.changed', { ...ready })
  assert.ok(view.find({ type: 'Text', text: /Action created/ }))
  await view.post('tasks.changed', { ...ready, workspaceId: 'other' })
  assert.equal(view.find({ type: 'Text', text: /Action created/ }), null)
  await clean(view)
})
