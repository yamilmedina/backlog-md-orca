import { assert, test } from 'orca/testing'
import { activeFilters, choiceOf, filterChoices as choicesFor, matchesFilters, NO_FILTERS, resolveFilters, visibleStatuses } from './filters'
import type { BacklogTask, TaskSnapshot } from './protocol'

const task = (id: string, extra: Partial<BacklogTask> = {}): BacklogTask => ({ id, title: id, status: 'To Do', labels: [], ...extra })
const snapshot = (tasks: BacklogTask[], board?: TaskSnapshot['board']): TaskSnapshot =>
  ({ state: 'ready', workspaceId: 'w', statuses: ['To Do', 'Done'], message: '', tasks, ...(board ? { board } : {}) })

const filterChoices = (value: TaskSnapshot) => choicesFor(value, value.statuses)

test('offers only fields that an active task uses', () => {
  const none = filterChoices(snapshot([task('A')]))
  assert.deepEqual(none.fields, [])
  assert.equal(none.ready, false)
  const archived = filterChoices(snapshot([task('A'), task('B', { priority: 'high', archived: true })]))
  assert.deepEqual(archived.fields, [])
  const used = filterChoices(snapshot([task('A', { labels: ['web-app'], assignees: ['ana'] }), task('B', { milestone: 'm-1', type: 'bug' })]))
  assert.deepEqual(used.fields.map(item => item.field), ['milestone', 'type', 'label', 'assignee'])
})

test('lists values with none only when some tickets lack the field', () => {
  const all = filterChoices(snapshot([task('A', { labels: ['b'] }), task('B', { labels: ['a', 'b'] })]))
  const label = all.fields[0]
  assert.deepEqual(label.options, [{ value: choiceOf('a'), label: 'a' }, { value: choiceOf('b'), label: 'b' }])
  assert.equal(label.hasNone, false)
  const some = filterChoices(snapshot([task('A', { assignees: ['x'] }), task('B', { assignees: [] }), task('C')]))
  assert.equal(some.fields[0].hasNone, true)
})

test('priorities and types follow config order and spelling, ignore case, and put unknown values last', () => {
  const board = { priorities: ['Urgent', 'High', 'Low'], types: ['bug', 'Feature'], milestones: [] }
  const choices = filterChoices(snapshot([
    task('A', { priority: 'low', type: 'feature' }), task('B', { priority: 'HIGH', type: 'zeta' }),
    task('C', { priority: 'weird', type: 'BUG' }), task('D', { priority: 'urgent' })
  ], board))
  const priority = choices.fields.find(item => item.field === 'priority')!
  assert.deepEqual(priority.options.map(item => item.label), ['Urgent', 'High', 'Low', 'weird'])
  const type = choices.fields.find(item => item.field === 'type')!
  assert.deepEqual(type.options.map(item => item.label), ['bug', 'Feature', 'zeta'])
  const filters = { ...NO_FILTERS, priority: choiceOf('high') }
  assert.deepEqual(['A', 'B', 'C', 'D'].filter(id => matchesFilters(
    { A: task('A', { priority: 'low' }), B: task('B', { priority: 'HIGH' }), C: task('C'), D: task('D', { priority: 'High' }) }[id]!, filters)), ['B', 'D'])
})

test('default priorities and types apply without a board', () => {
  const choices = filterChoices(snapshot([task('A', { priority: 'low', type: 'task' }), task('B', { priority: 'high', type: 'bug' })]))
  assert.deepEqual(choices.fields[0].options.map(item => item.label), ['High', 'Low'])
  assert.deepEqual(choices.fields[1].options.map(item => item.label), ['bug', 'task'])
})

test('milestones show titles, fall back to the id and sort by id', () => {
  const board = { priorities: [], types: [], milestones: [{ id: 'm-2', title: 'Beta' }, { id: 'm-10', title: 'Gamma' }] }
  const choices = filterChoices(snapshot([task('A', { milestone: 'm-10' }), task('B', { milestone: 'm-2' }), task('C', { milestone: 'm-3' })], board))
  assert.deepEqual(choices.fields[0].options, [
    { value: choiceOf('m-2'), label: 'Beta' }, { value: choiceOf('m-3'), label: 'm-3' }, { value: choiceOf('m-10'), label: 'Gamma' }
  ])
})

test('ready checkbox is offered only when the CLI sends isReady', () => {
  assert.equal(filterChoices(snapshot([task('A', { isReady: false })])).ready, true)
  assert.equal(filterChoices(snapshot([task('A', { isReady: undefined })])).ready, false)
})

test('filters combine with AND, none matches missing values, and ready needs isReady true', () => {
  const a = task('A', { milestone: 'm-1', labels: ['web-app'], isReady: true })
  const b = task('B', { milestone: 'm-1', labels: ['api-server'] })
  const c = task('C', { labels: ['web-app'], isReady: true })
  const both = { ...NO_FILTERS, milestone: choiceOf('m-1'), label: choiceOf('web-app') }
  assert.deepEqual([a, b, c].filter(item => matchesFilters(item, both)), [a])
  assert.deepEqual([a, b, c].filter(item => matchesFilters(item, { ...NO_FILTERS, milestone: 'none' })), [c])
  assert.deepEqual([a, b, c].filter(item => matchesFilters(item, { ...NO_FILTERS, ready: true })), [a, c])
  assert.deepEqual([a, b, c].filter(item => matchesFilters(item, NO_FILTERS)), [a, b, c])
})

test('a remembered value that no longer exists counts as all', () => {
  const choices = filterChoices(snapshot([task('A', { labels: ['web-app'] }), task('B')]))
  const stored = { ...NO_FILTERS, label: choiceOf('gone'), milestone: choiceOf('m-1'), type: 'none', ready: true }
  const resolved = resolveFilters(stored, choices)
  assert.deepEqual(resolved, { ...NO_FILTERS, ready: false })
  assert.equal(activeFilters(resolved), 0)
  assert.equal(resolveFilters({ ...NO_FILTERS, label: 'none' }, choices).label, 'none')
  assert.equal(activeFilters({ ...NO_FILTERS, label: 'none', ready: true }), 2)
})

test('choices come only from tickets that can be shown: not archived and with a configured status', () => {
  const choices = filterChoices(snapshot([
    task('A', { labels: ['web-app'], isReady: true }),
    task('B', { status: 'Removed', labels: ['ghost'], milestone: 'm-9', assignees: ['zed'], isReady: true }),
    task('C', { labels: ['gone'], archived: true })
  ]))
  assert.deepEqual(choices.fields.map(item => item.field), ['label'])
  assert.deepEqual(choices.fields[0].options.map(item => item.label), ['web-app'])
  assert.equal(choices.fields[0].hasNone, false)
  assert.equal(filterChoices(snapshot([task('B', { status: 'Removed', isReady: true })])).ready, false)
})

test('with the last status hidden, its tickets add no values, none or ready', () => {
  const value = snapshot([
    task('A', { labels: ['web-app'] }),
    task('B', { status: 'Done', labels: ['archive-only'], milestone: 'm-1', isReady: true }),
    task('C', { status: 'Done' })
  ])
  const hidden = choicesFor(value, visibleStatuses(value))
  assert.deepEqual(hidden.fields.map(item => item.field), ['label'])
  assert.deepEqual(hidden.fields[0].options.map(item => item.label), ['web-app'])
  assert.equal(hidden.fields[0].hasNone, false)
  assert.equal(hidden.ready, false)
  const shown = choicesFor({ ...value, showDone: true }, visibleStatuses({ ...value, showDone: true }))
  assert.deepEqual(shown.fields.map(item => item.field), ['milestone', 'label'])
  assert.equal(shown.fields[1].hasNone, true)
  assert.equal(shown.ready, true)
})
