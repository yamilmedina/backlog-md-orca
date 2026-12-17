import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { TaskSnapshot } from './protocol'

const board: TaskSnapshot = {
  state: 'ready', workspaceId: 'web-app', message: '', statuses: ['To Do', 'In Review', 'Done'],
  board: { priorities: ['High', 'Low'], types: ['bug', 'feature'], milestones: [{ id: 'm-1', title: 'Launch' }] },
  tasks: [
    { id: 'TASK-1', title: 'Login page', status: 'To Do', labels: ['web-app'], milestone: 'm-1', priority: 'high', type: 'feature', assignees: ['ana'], isReady: true },
    { id: 'TASK-2', title: 'Rate limit', status: 'To Do', labels: ['api-server'], priority: 'low', type: 'bug', isReady: false },
    { id: 'TASK-3', title: 'Audit log', status: 'In Review', labels: ['api-server'], milestone: 'm-1', assignees: ['ben'], isReady: true },
    { id: 'TASK-4', title: 'Old release', status: 'Done', labels: [], milestone: 'm-1', priority: 'high' },
    { id: 'TASK-5', title: 'Dropped', status: 'To Do', labels: ['hidden-label'], archived: true, assignees: ['zed'] }
  ]
}

const draw = (snapshot: TaskSnapshot = board, persisted?: Record<string, unknown>) =>
  mount(panel, { host: mockHost({ requests: { 'tasks.get': snapshot } }), ...(persisted ? { persisted: { plugin: persisted } } : {}) })
const items = (view: Awaited<ReturnType<typeof draw>>) => view.findAll({ type: 'ListItem' }).map(item => item.label!.slice(0, 6))
const labels = (view: Awaited<ReturnType<typeof draw>>, select: string) =>
  (view.find({ type: 'Select', label: select })!.props.options as { label: string }[]).map(item => item.label)
const filters = (view: Awaited<ReturnType<typeof draw>>) => view.find({ type: 'Collapsible', label: 'Filters' })!

test('Filters starts closed, counts active filters and lists only used fields', async () => {
  const view = await draw()
  assert.match(filters(view).text, /No active filters/)
  assert.equal(view.find({ label: 'Milestone' }), null)
  await view.toggle({ type: 'Collapsible', label: 'Filters' })
  for (const label of ['Milestone', 'Priority', 'Type', 'Label', 'Assignee']) assert.ok(view.find({ type: 'Select', label }), label)
  assert.ok(view.find({ type: 'Checkbox', label: 'Ready to start only' }))
  assert.equal(view.find({ type: 'Button', text: 'Clear filters' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('fields no active ticket uses are not offered, nor the ready checkbox without isReady', async () => {
  const plain = { ...board, showDone: true, tasks: board.tasks.filter(task => task.id === 'TASK-4' || task.id === 'TASK-5').map(({ isReady, ...rest }) => rest) }
  const view = await draw(plain)
  await view.toggle({ type: 'Collapsible', label: 'Filters' })
  assert.deepEqual(view.findAll({ type: 'Select' }).map(item => item.label), ['Agent', 'Milestone', 'Priority'])
  assert.equal(view.find({ type: 'Checkbox' }), null)
  await view.unmount()
})

test('filters combine, update counts and clear', async () => {
  const view = await draw()
  await view.toggle({ type: 'Collapsible', label: 'Filters' })
  await view.select({ type: 'Select', label: 'Label' }, 'v:api-server')
  assert.deepEqual(items(view), ['TASK-2', 'TASK-3'])
  assert.match(view.find({ type: 'Collapsible', label: 'To Do' })!.text, /1 tasks/)
  assert.match(filters(view).text, /1 active filter/)
  await view.select({ type: 'Select', label: 'Milestone' }, 'v:m-1')
  assert.deepEqual(items(view), ['TASK-3'])
  await view.toggle({ type: 'Checkbox', label: 'Ready to start only' })
  assert.match(filters(view).text, /3 active filters/)
  await view.select({ type: 'Select', label: 'Assignee' }, 'none')
  assert.deepEqual(items(view), [])
  await view.press({ type: 'Button', text: 'Clear filters' })
  assert.match(filters(view).text, /No active filters/)
  assert.deepEqual(items(view), ['TASK-1', 'TASK-2', 'TASK-3'])
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('milestones show titles, priorities follow config order and none appears only when needed', async () => {
  const view = await draw()
  await view.toggle({ type: 'Collapsible', label: 'Filters' })
  assert.deepEqual(labels(view, 'Milestone'), ['All', 'Launch', 'None'])
  assert.deepEqual(labels(view, 'Priority'), ['All', 'High', 'Low', 'None'])
  await view.unmount()
})

test('filters work with search in every visible status', async () => {
  const view = await draw({ ...board, showDone: true })
  await view.toggle({ type: 'Collapsible', label: 'Filters' })
  await view.select({ type: 'Select', label: 'Milestone' }, 'v:m-1')
  assert.deepEqual(items(view), ['TASK-1', 'TASK-3', 'TASK-4'])
  await view.type({ label: 'Search tasks' }, 'old', { replace: true })
  assert.deepEqual(items(view), ['TASK-4'])
  await view.unmount()
})

test('filters are remembered per board and values that vanished count as all', async () => {
  const view = await draw(board, { filters: { workspaceId: 'web-app', filters: { label: 'v:api-server', priority: 'v:gone', ready: true } } })
  assert.deepEqual(items(view), ['TASK-3'])
  assert.match(filters(view).text, /2 active filters/)
  await view.toggle({ type: 'Collapsible', label: 'Filters' })
  assert.equal(view.find({ type: 'Select', label: 'Priority' })!.props.value, 'all')
  await view.select({ type: 'Select', label: 'Type' }, 'v:bug')
  assert.deepEqual(view.persisted.plugin.filters, { workspaceId: 'web-app', filters: { milestone: 'all', priority: 'all', type: 'v:bug', label: 'v:api-server', assignee: 'all', ready: true } })
  await view.unmount()
  const other = await draw({ ...board, workspaceId: 'api-server' }, { filters: { workspaceId: 'web-app', filters: { label: 'v:api-server' } } })
  assert.match(filters(other).text, /No active filters/)
  assert.equal(items(other).length, 3)
  await other.unmount()
})

test('malformed stored filters are ignored', async () => {
  for (const stored of [null, 'x', { workspaceId: 'web-app', filters: 'x' }, { workspaceId: 'web-app', filters: { label: 7, ready: 'yes' } }]) {
    const view = await draw(board, { filters: stored })
    assert.match(filters(view).text, /No active filters/)
    assert.deepEqual(view.errors, [])
    await view.unmount()
  }
})

test('values used only by tickets in the hidden last status are not offered until showDone is on', async () => {
  const view = await draw()
  await view.toggle({ type: 'Collapsible', label: 'Filters' })
  assert.deepEqual(labels(view, 'Milestone'), ['All', 'Launch', 'None'])
  await view.post('tasks.changed', { ...board, tasks: board.tasks.map(task => task.id === 'TASK-3' ? { ...task, milestone: undefined } : task).filter(task => task.id !== 'TASK-1') })
  assert.equal(view.find({ type: 'Select', label: 'Milestone' }), null)
  await view.post('tasks.changed', { ...board, showDone: true, tasks: board.tasks.map(task => task.id === 'TASK-3' ? { ...task, milestone: undefined } : task).filter(task => task.id !== 'TASK-1') })
  assert.deepEqual(labels(view, 'Milestone'), ['All', 'Launch', 'None'])
  await view.unmount()
})

test('with nothing matching, the empty state follows the search or filter, else the hidden last status', async () => {
  const view = await draw({ ...board, tasks: board.tasks.filter(task => task.status === 'Done') })
  assert.ok(view.find({ type: 'EmptyState', label: 'No tasks to show' }))
  assert.match(view.find({ type: 'EmptyState' })!.text, /last status are hidden/)
  await view.type({ label: 'Search tasks' }, 'nothing', { replace: true })
  assert.ok(view.find({ type: 'EmptyState', label: 'No matching tasks' }))
  await view.unmount()
  const filtered = await draw(board, { filters: { workspaceId: 'web-app', filters: { label: 'v:web-app', type: 'v:bug' } } })
  assert.ok(filtered.find({ type: 'EmptyState', label: 'No matching tasks' }))
  await filtered.unmount()
})
