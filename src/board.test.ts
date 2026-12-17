import { assert, test } from 'orca/testing'
import { mkdtemp, mkdir, writeFile, rm, rename, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { cleanTask, configList, readBoard, watchBoard, type BoardData } from './board'
import { configStatuses } from './worker'

const CONFIG = 'statuses: ["To Do", "Done"]\npriorities: ["Urgent", High]\ntypes:\n  - bug\n  - "Big Feature"\n'

async function folder(config = CONFIG): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'backlog-board-'))
  await writeFile(join(path, 'config.yml'), config)
  return path
}
const milestone = (path: string, name: string, id: string, title: string) =>
  writeFile(join(path, 'milestones', name), `---\nid: ${id}\ntitle: ${title}\n---\n\n## Description\n`)

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the board')
    await delay(10)
  }
}

test('configList reads any key with the status parser and reports a missing key', () => {
  assert.deepEqual(configList(CONFIG, 'priorities'), ['Urgent', 'High'])
  assert.deepEqual(configList(CONFIG, 'types'), ['bug', 'Big Feature'])
  assert.equal(configList('statuses: [A]\n', 'types'), undefined)
  assert.deepEqual(configStatuses(CONFIG), ['To Do', 'Done'])
  assert.throws(() => configStatuses('types: [a]\n'))
})

test('readBoard reads config lists and milestone titles, with defaults and the id as fallback', async () => {
  const path = await folder()
  try {
    await mkdir(join(path, 'milestones'))
    await milestone(path, 'm-0 - v1.md', 'm-0', '"v1.0 \\"first\\""')
    await milestone(path, 'm-1 - next.md', "'m-1'", 'Next')
    await writeFile(join(path, 'milestones', 'm-2 - no title.md'), '---\nid: m-2\n---\n')
    await writeFile(join(path, 'milestones', 'notes.txt'), 'ignored')
    await writeFile(join(path, 'milestones', 'broken.md'), 'no front matter')
    const board = await readBoard(path)
    assert.deepEqual(board.statuses, ['To Do', 'Done'])
    assert.deepEqual(board.priorities, ['Urgent', 'High'])
    assert.deepEqual(board.types, ['bug', 'Big Feature'])
    assert.deepEqual(board.milestones, [{ id: 'm-0', title: 'v1.0 "first"' }, { id: 'm-1', title: 'Next' }, { id: 'm-2', title: 'm-2' }])
    await rm(join(path, 'milestones'), { recursive: true })
    await writeFile(join(path, 'config.yml'), 'statuses: [A]\n')
    const bare = await readBoard(path)
    assert.deepEqual(bare.priorities, ['High', 'Medium', 'Low'])
    assert.deepEqual(bare.types, ['bug', 'feature', 'enhancement', 'task', 'chore', 'docs', 'spike'])
    assert.deepEqual(bare.milestones, [])
  } finally { await rm(path, { recursive: true, force: true }) }
})

test('watchBoard publishes changes once, keeps the last good data and survives a missing milestones folder', async () => {
  const path = await folder()
  const seen: BoardData[] = []
  const close = watchBoard(path, board => seen.push(board), 20)
  try {
    await until(() => seen.length === 1)
    // Rewriting identical content publishes nothing.
    await writeFile(join(path, 'config.yml'), CONFIG)
    await delay(150)
    assert.equal(seen.length, 1)
    // An editor replaces the file: the folder watcher still notices.
    await writeFile(join(path, 'config.tmp'), CONFIG.replace('Urgent', 'Critical'))
    await rename(join(path, 'config.tmp'), join(path, 'config.yml'))
    await until(() => seen.length === 2)
    assert.deepEqual(seen[1].priorities, ['Critical', 'High'])
    // A config that is broken mid-edit publishes nothing, and its repair publishes again.
    await writeFile(join(path, 'config.yml'), 'statuses: ["unterminated\n')
    await delay(150)
    assert.equal(seen.length, 2)
    await writeFile(join(path, 'config.yml'), CONFIG)
    await until(() => seen.length === 3)
    // The milestones folder appears later.
    await mkdir(join(path, 'milestones'))
    await milestone(path, 'm-0 - v1.md', 'm-0', 'v1')
    await until(() => seen.length === 4)
    assert.deepEqual(seen[3].milestones, [{ id: 'm-0', title: 'v1' }])
    await milestone(path, 'm-0 - v1.md', 'm-0', 'Renamed')
    await until(() => seen.length === 5)
    assert.equal(seen[4].milestones[0].title, 'Renamed')
    // The folder is replaced entirely.
    await rm(join(path, 'milestones'), { recursive: true })
    await until(() => seen.length === 6)
    await mkdir(join(path, 'milestones'))
    await milestone(path, 'm-7 - again.md', 'm-7', 'Again')
    await until(() => seen.length === 7)
    assert.deepEqual(seen[6].milestones, [{ id: 'm-7', title: 'Again' }])
  } finally {
    close()
    await rm(path, { recursive: true, force: true })
  }
})

test('closing the watcher stops every callback', async () => {
  const path = await folder()
  await mkdir(join(path, 'milestones'))
  const seen: BoardData[] = []
  const close = watchBoard(path, board => seen.push(board), 20)
  try {
    await until(() => seen.length === 1)
    await writeFile(join(path, 'config.yml'), CONFIG.replace('Urgent', 'Critical'))
    close()
    await milestone(path, 'm-0 - v1.md', 'm-0', 'v1')
    await delay(200)
    assert.equal(seen.length, 1)
    close()
  } finally { await rm(path, { recursive: true, force: true }) }
})

test('cleanTask drops optional fields with the wrong type and keeps valid ones', () => {
  const base = { id: 'TASK-1', title: 't', status: 'To Do', labels: [] }
  assert.deepEqual(cleanTask({ ...base, milestone: 'm-1', priority: 'high', type: 'bug', assignees: ['ana'], isReady: true }),
    { ...base, milestone: 'm-1', priority: 'high', type: 'bug', assignees: ['ana'], isReady: true })
  assert.deepEqual(cleanTask({ ...base, milestone: null, priority: null }), { ...base, milestone: null, priority: null })
  const wrong = cleanTask({ ...base, milestone: 3, priority: { a: 1 }, type: [], assignees: 'ana', isReady: 'yes' } as never)
  assert.deepEqual(wrong, base)
  assert.deepEqual(cleanTask({ ...base, assignees: ['ana', 7] } as never), { ...base, assignees: ['ana'] })
})

test('a quoted scalar followed by a comment keeps its value', async () => {
  assert.deepEqual(configList('priorities:\n  - "Urgent" # first\n  - \'Hi\'\'gh\' # second\n  - Low # third\n', 'priorities'), ['Urgent', "Hi'gh", 'Low'])
  const path = await folder()
  try {
    await mkdir(join(path, 'milestones'))
    await writeFile(join(path, 'milestones', 'm-0.md'), '---\nid: "m-0" # id\ntitle: "Quoted" # note\n---\n')
    await writeFile(join(path, 'milestones', 'm-1.md'), "---\nid: m-1\ntitle: 'It''s' # note\n---\n")
    assert.deepEqual((await readBoard(path)).milestones, [{ id: 'm-0', title: 'Quoted' }, { id: 'm-1', title: "It's" }])
  } finally { await rm(path, { recursive: true, force: true }) }
})

test('milestone files must be regular files inside the milestones folder and at most 64 KB', async () => {
  const path = await folder()
  const outside = await mkdtemp(join(tmpdir(), 'backlog-outside-'))
  try {
    await mkdir(join(path, 'milestones'))
    await milestone(path, 'm-0 - fine.md', 'm-0', 'Fine')
    await writeFile(join(outside, 'secret.md'), '---\nid: m-9\ntitle: Outside\n---\n')
    await symlink(join(outside, 'secret.md'), join(path, 'milestones', 'm-9 - link.md'))
    await symlink(join(path, 'milestones', 'm-0 - fine.md'), join(path, 'milestones', 'm-8 - inner.md'))
    await mkdir(join(path, 'milestones', 'm-7 - folder.md'))
    await writeFile(join(path, 'milestones', 'm-6 - big.md'), `---\nid: m-6\ntitle: Big\n---\n${'x'.repeat(64 * 1024)}`)
    assert.deepEqual((await readBoard(path)).milestones, [{ id: 'm-0', title: 'Fine' }])
    await rm(join(path, 'milestones'), { recursive: true })
    await mkdir(join(outside, 'milestones'))
    await writeFile(join(outside, 'milestones', 'm-5.md'), '---\nid: m-5\ntitle: Linked folder\n---\n')
    await symlink(join(outside, 'milestones'), join(path, 'milestones'))
    assert.deepEqual((await readBoard(path)).milestones, [])
  } finally {
    await rm(path, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})
