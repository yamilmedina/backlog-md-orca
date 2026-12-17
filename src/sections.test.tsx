import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { BacklogTask, TaskSnapshot } from './protocol'

const many: BacklogTask[] = Array.from({ length: 2000 }, (_, index) => ({
  id: `TASK-${index + 100}`, title: `Finished item ${index}`, status: 'Done', labels: ['web-app', 'api-server', 'docs'], priority: 'high'
}))
const big: TaskSnapshot = {
  state: 'ready', workspaceId: 'web-app', message: '', statuses: ['To Do', 'Done'],
  tasks: [{ id: 'TASK-1', title: 'Open one', status: 'To Do', labels: [] }, ...many]
}
const draw = (snapshot: TaskSnapshot = big) => mount(panel, { host: mockHost({ requests: { 'tasks.get': snapshot } }) })
const rows = (view: Awaited<ReturnType<typeof draw>>) => view.findAll({ type: 'ListItem' }).length

test('a closed section with 2000 tickets builds no rows and the rest of the panel stays', async () => {
  const view = await draw()
  assert.deepEqual(view.errors, [])
  assert.equal(rows(view), 1)
  assert.match(view.find({ type: 'Collapsible', label: 'Done' })!.text, /2000 tasks/)
  await view.unmount()
})

test('an opened section draws 50 rows and adds 50 per press, keeping the full count', async () => {
  const view = await draw()
  await view.toggle({ type: 'Collapsible', label: 'Done' })
  assert.deepEqual(view.errors, [])
  assert.equal(rows(view), 51)
  assert.match(view.find({ type: 'Collapsible', label: 'Done' })!.text, /2000 tasks/)
  await view.press({ type: 'Button', text: 'Show 50 more · Done' })
  assert.equal(rows(view), 101)
  assert.match(view.find({ type: 'Collapsible', label: 'Done' })!.text, /2000 tasks/)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('a search matching every finished ticket opens the section with 50 rows', async () => {
  const view = await draw()
  await view.type({ label: 'Search tasks' }, 'finished', { replace: true })
  assert.deepEqual(view.errors, [])
  assert.equal(rows(view), 50)
  assert.ok(view.find({ type: 'Button', text: 'Show 50 more · Done' }))
  await view.unmount()
})

test('hand-chosen sections and extra rows do not carry over to another board', async () => {
  const view = await draw()
  await view.toggle({ type: 'Collapsible', label: 'Done' })
  await view.press({ type: 'Button', text: 'Show 50 more · Done' })
  await view.press({ type: 'Button', text: 'Show 50 more · Done' })
  assert.equal(rows(view), 151)
  await view.post('tasks.changed', { ...big, workspaceId: 'api-server' })
  assert.equal(rows(view), 1)
  await view.toggle({ type: 'Collapsible', label: 'Done' })
  assert.equal(rows(view), 51)
  await view.unmount()
})
