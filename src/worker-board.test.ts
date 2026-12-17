import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import * as main from './worker'
import type { Discovery } from './worker'
import type { TaskSnapshot } from './protocol'

const fixture = resolve('src/fixtures/backlog-fields.cjs')
const io: Discovery = { home: '/fake/home', shell: '/bin/zsh', executable: async path => path === fixture, lookup: async () => fixture }

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the worker')
    await delay(10)
  }
}

test('snapshots carry the board, follow config and milestone edits, clean bad fields and stop on deactivate', async () => {
  const path = await mkdtemp(join(tmpdir(), 'backlog-worker-board-'))
  await mkdir(join(path, 'backlog/milestones'), { recursive: true })
  await writeFile(join(path, 'backlog/config.yml'), 'statuses: ["To Do", "Done"]\npriorities: [Urgent, High]\n')
  await writeFile(join(path, 'backlog/milestones/m-0 - first.md'), '---\nid: m-0\ntitle: "First"\n---\n')
  const host = mockHost({ results: {
    'workspace.readContext': { workspaceId: 'one', branch: 'main', displayName: 'one', terminals: [] },
    'workspace.list': { workspaces: [{ id: 'one', path, kind: 'folder', name: 'one', branch: 'main', hostId: 'local' }], truncated: false }
  } })
  const worker = await mountWorker({ ...main, default: orca => main.default(orca, io) }, { host })
  const latest = async () => worker.request('tasks.get') as Promise<TaskSnapshot>
  try {
    await until(() => worker.posts.some(post => {
      const snapshot = post.payload as TaskSnapshot
      return snapshot.state === 'ready' && snapshot.board?.milestones[0]?.title === 'First'
    }))
    const first = await latest()
    assert.deepEqual(first.board, { priorities: ['Urgent', 'High'], types: ['bug', 'feature', 'enhancement', 'task', 'chore', 'docs', 'spike'], milestones: [{ id: 'm-0', title: 'First' }] })
    assert.deepEqual(first.tasks[1], { id: 'TASK-002', title: 'Bad', status: 'To Do', labels: [] })
    assert.equal(first.tasks[0].isReady, true)
    await writeFile(join(path, 'backlog/milestones/m-0 - first.md'), '---\nid: m-0\ntitle: "Renamed"\n---\n')
    await until(() => (worker.posts.at(-1)!.payload as TaskSnapshot).board?.milestones[0]?.title === 'Renamed')
    await worker.deactivate()
    const count = worker.posts.length
    await writeFile(join(path, 'backlog/milestones/m-0 - first.md'), '---\nid: m-0\ntitle: "After"\n---\n')
    await delay(400)
    assert.equal(worker.posts.length, count)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    await rm(path, { recursive: true, force: true })
  }
})

async function boardWorkspace(mode: string, cli: string) {
  const path = await mkdtemp(join(tmpdir(), 'backlog-worker-board-'))
  await mkdir(join(path, 'backlog/milestones'), { recursive: true })
  await writeFile(join(path, 'backlog/config.yml'), 'statuses: ["To Do", "Done"]\n')
  await writeFile(join(path, 'mode'), mode)
  const host = mockHost({ results: {
    'workspace.readContext': { workspaceId: 'one', branch: 'main', displayName: 'one', terminals: [] },
    'workspace.list': { workspaces: [{ id: 'one', path, kind: 'folder', name: 'one', branch: 'main', hostId: 'local' }], truncated: false }
  } })
  const executable = resolve(cli)
  const worker = await mountWorker({ ...main, default: orca => main.default(orca, { ...io, executable: async file => file === executable, lookup: async () => executable }) }, { host })
  return { path, worker }
}
const lastSnapshot = (worker: Awaited<ReturnType<typeof boardWorkspace>>['worker']) => (worker.posts.at(-1)?.payload ?? { state: 'loading', statuses: [], tasks: [] }) as TaskSnapshot

test('editing statuses in config.yml updates the panel unless the CLI supplied its own', async () => {
  const fallback = await boardWorkspace('normal', 'src/fixtures/backlog-fields.cjs')
  try {
    await until(() => (lastSnapshot(fallback.worker)).state === 'ready')
    assert.deepEqual(lastSnapshot(fallback.worker).statuses, ['To Do', 'Done'])
    await writeFile(join(fallback.path, 'backlog/config.yml'), 'statuses: ["Queued", "Doing", "Finished"]\n')
    await until(() => lastSnapshot(fallback.worker).statuses.length === 3)
    assert.deepEqual(lastSnapshot(fallback.worker).statuses, ['Queued', 'Doing', 'Finished'])
  } finally {
    await fallback.worker.deactivate()
    await rm(fallback.path, { recursive: true, force: true })
  }
  const cli = await boardWorkspace('statuses', 'src/fixtures/backlog.cjs')
  try {
    await until(() => lastSnapshot(cli.worker).state === 'ready')
    assert.deepEqual(lastSnapshot(cli.worker).statuses, ['Custom', 'Finished'])
    await writeFile(join(cli.path, 'backlog/config.yml'), 'statuses: ["Queued", "Doing", "Finished"]\npriorities: [Urgent]\n')
    await until(() => lastSnapshot(cli.worker).board?.priorities[0] === 'Urgent')
    assert.deepEqual(lastSnapshot(cli.worker).statuses, ['Custom', 'Finished'])
  } finally {
    await cli.worker.deactivate()
    await rm(cli.path, { recursive: true, force: true })
  }
})

test('a failed CLI watcher also stops the board watcher', async () => {
  const { path, worker } = await boardWorkspace('error', 'src/fixtures/backlog.cjs')
  try {
    await until(() => lastSnapshot(worker).state === 'cli-error')
    const count = worker.posts.length
    await writeFile(join(path, 'backlog/config.yml'), 'statuses: [A, B]\npriorities: [Urgent]\n')
    await delay(500)
    assert.equal(worker.posts.length, count)
  } finally {
    await worker.deactivate()
    await rm(path, { recursive: true, force: true })
  }
})

test('a CLI that cannot be started closes the board watcher', async () => {
  const path = await mkdtemp(join(tmpdir(), 'backlog-worker-board-'))
  await mkdir(join(path, 'backlog'), { recursive: true })
  await writeFile(join(path, 'backlog/config.yml'), 'statuses: ["To Do", "Done"]\n')
  const host = mockHost({ results: {
    'workspace.readContext': { workspaceId: 'one', branch: 'main', displayName: 'one', terminals: [] },
    'workspace.list': { workspaces: [{ id: 'one', path, kind: 'folder', name: 'one', branch: 'main', hostId: 'local' }], truncated: false }
  } })
  // A NUL byte makes execFile throw synchronously, like an executable the system cannot run.
  const broken = '/bin/broken\0backlog'
  const worker = await mountWorker({ ...main, default: orca => main.default(orca, { ...io, executable: async file => file === broken, lookup: async () => broken }) }, { host })
  try {
    await until(() => lastSnapshot(worker).state === 'cli-error')
    const count = worker.posts.length
    await writeFile(join(path, 'backlog/config.yml'), 'statuses: [A, B]\npriorities: [Urgent]\n')
    await delay(500)
    assert.equal(worker.posts.length, count)
  } finally {
    await worker.deactivate()
    await rm(path, { recursive: true, force: true })
  }
})
