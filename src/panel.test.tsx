import { assert, hostError, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import { ready, states } from './panel-data'
import type { TaskSnapshot } from './protocol'

async function draw(snapshot: TaskSnapshot = ready) {
  return mount(panel, { host: mockHost({ requests: { 'tasks.get': snapshot, 'tasks.open': { opened: true } } }) })
}

const sections = (view: Awaited<ReturnType<typeof draw>>) => view.findAll({ type: 'Collapsible' }).filter(item => item.label !== 'Filters')

async function clean(view: Awaited<ReturnType<typeof draw>>) {
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
}

test('every status has a section with its count, in order, and the last one starts collapsed', async () => {
  const view = await draw()
  const found = sections(view)
  assert.deepEqual(found.map(item => item.label), ['Queued', 'In Review', 'Finished'])
  for (const section of found) assert.match(section.text, /1 tasks/)
  assert.deepEqual(view.findAll({ type: 'ListItem' }).map(item => item.label), ['TASK-001 · Build the list', 'TASK-002 · Polish keyboard navigation'])
  assert.ok(view.find({ type: 'Badge', text: 'accessibility' }))
  assert.ok(view.find({ type: 'Badge', text: 'high' }))
  assert.ok(view.find({ type: 'Text', text: '2/4 criteria' }))
  await view.toggle({ type: 'Collapsible', label: 'Queued' })
  assert.equal(view.find({ type: 'ListItem', label: /TASK-001/ }), null)
  await view.toggle({ type: 'Collapsible', label: 'Queued' })
  assert.ok(view.find({ type: 'ListItem', label: /TASK-001/ }))
  await view.toggle({ type: 'Collapsible', label: 'Finished' })
  assert.ok(view.find({ type: 'ListItem', label: /TASK-003/ }))
  await clean(view)
})

test('showDone explicitly true opens the last status and updates from events', async () => {
  const view = await draw({ ...ready, showDone: true })
  assert.deepEqual(sections(view).map(item => item.label), ready.statuses)
  assert.ok(view.find({ type: 'ListItem', label: /TASK-003/ }))
  await view.post('tasks.changed', { ...ready, showDone: false })
  assert.equal(view.find({ type: 'ListItem', label: /TASK-003/ }), null)
  await clean(view)
})

test('search finds tasks in the last status and opens its section unless the user closed it', async () => {
  const view = await draw()
  await view.type({ label: 'Search tasks' }, 'ship', { replace: true })
  assert.deepEqual(view.findAll({ type: 'ListItem' }).map(item => item.label), ['TASK-003 · Ship the panel'])
  assert.match(view.find({ type: 'Collapsible', label: 'Finished' })!.text, /1 tasks/)
  await view.toggle({ type: 'Collapsible', label: 'Finished' })
  assert.equal(view.find({ type: 'ListItem', label: /TASK-003/ }), null)
  await view.type({ label: 'Search tasks' }, '', { replace: true })
  assert.equal(view.find({ type: 'ListItem', label: /TASK-003/ }), null)
  await clean(view)
})

test('archived tasks stay hidden in every status', async () => {
  const view = await draw({ ...ready, showDone: true, tasks: [...ready.tasks, { id: 'TASK-009', title: 'Old', status: 'Finished', labels: [], archived: true }] })
  assert.equal(view.find({ type: 'ListItem', label: /TASK-009/ }), null)
  assert.match(view.find({ type: 'Collapsible', label: 'Finished' })!.text, /1 tasks/)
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
  const view = await draw({ ...ready, settings: { backlogPath: '', counterStatus: '', showDone: false, startCommand: 'make task ID={id}', dispatchPrompt: '', agents: 'codex,unknown,$(bad)' } })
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
