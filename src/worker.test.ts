import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import { mkdtemp, mkdir, writeFile, readFile, rm, access, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { sameBoard } from './actions'
import * as main from './worker'
import type { Discovery } from './worker'
import type { TaskSnapshot } from './protocol'
import type { OrcaWorkerApi } from 'orca/worker'

type Preview = { kind: 'preview'; token: string; description: string }
const fixture = resolve('src/fixtures/backlog.cjs')
const context = (workspaceId: string) => ({ workspaceId, branch: 'main', displayName: workspaceId, terminals: [] })
const row = (id: string, path: string) => ({ id, path, kind: 'folder', name: id, branch: 'main', hostId: 'local' })
const fakeIo = (available = true): Discovery => ({
  home: '/fake/home', shell: '/bin/zsh',
  executable: async path => available && path === fixture,
  lookup: async (_file, args) => args[0] === 'prefix' ? '/missing' : fixture
})

async function workspace(mode = 'normal'): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'backlog-worker-'))
  await mkdir(join(path, 'backlog'))
  await writeFile(join(path, 'backlog/config.yml'), 'statuses: ["To Do", "In Review", "Done"]\n')
  await writeFile(join(path, 'mode'), mode)
  return path
}

async function until(check: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 5000
  while (!await check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for watcher')
    await delay(10)
  }
}

async function exists(path: string): Promise<boolean> {
  try { await access(path); return true } catch { return false }
}

function hostFor(paths: string[]) {
  return mockHost({ results: {
    'workspace.readContext': context('one'),
    'workspace.list': { workspaces: paths.map((path, index) => row(index === 0 ? 'one' : 'two', path)), truncated: false }
  } })
}

test('binary resolution checks each source in order and never interpolates shell text', async () => {
  const candidates = ['/configured/backlog', '/opt/homebrew/bin/backlog', '/usr/local/bin/backlog', '/home/test/.bun/bin/backlog', '/npm/bin/backlog', '/login/backlog']
  for (let winner = 0; winner < candidates.length; winner++) {
    const probes: string[] = []
    const calls: [string, string[]][] = []
    const io: Discovery = {
      home: '/home/test', shell: '/bin/zsh',
      executable: async path => { probes.push(path); return path === candidates[winner] },
      lookup: async (file, args) => { calls.push([file, args]); return file === 'npm' ? '/npm' : '/login/backlog' }
    }
    assert.equal(await main.resolveBacklog(candidates[0], io), candidates[winner])
    assert.deepEqual(probes, candidates.slice(0, winner + 1))
    assert.deepEqual(calls, winner < 4 ? [] : winner === 4 ? [['npm', ['prefix', '-g']]] :
      [['npm', ['prefix', '-g']], ['/bin/zsh', ['-lc', 'command -v backlog']]])
  }
  const commands: string[][] = []
  assert.equal(await main.resolveBacklog('$(touch /tmp/untrusted)', {
    home: '/missing', shell: '/bin/zsh', executable: async () => false,
    lookup: async (_file, args) => { commands.push(args); throw new Error('missing') }
  }), null)
  assert.deepEqual(commands, [['prefix', '-g'], ['-lc', 'command -v backlog']])
})

test('frames JSON values across arbitrary chunks and parses YAML status sequences', () => {
  const stream = new main.JsonValues()
  const source = '  {"a":"} \\\" ["}\n{"b":[1,2]} '
  const values: unknown[] = []
  for (const char of source) values.push(...stream.push(char))
  assert.deepEqual(values, [{ a: '} " [' }, { b: [1, 2] }])
  assert.deepEqual(main.configStatuses('statuses: ["To, Do", \'It\'\'s Done\'] # note'), ['To, Do', "It's Done"])
  assert.deepEqual(main.configStatuses('statuses:\n  - To Do # comment\n  - "Done"\nlabels: []'), ['To Do', 'Done'])
})

test('fake watch replaces snapshots, posts both lists, and stops on switch and deactivate', async () => {
  const first = await workspace()
  const second = await workspace('statuses')
  // A CLI status list must bypass YAML parsing, including unsupported YAML syntax.
  await writeFile(join(second, 'backlog/config.yml'), 'statuses: *configured-elsewhere\n')
  const host = hostFor([first, second])
  const worker = await mountWorker({ ...main, default: orca => main.default(orca, fakeIo()) }, { host })
  try {
    await until(async () => (await worker.request('tasks.get')).tasks[0]?.status === 'Done')
    const snapshot = await worker.request('tasks.get')
    assert.deepEqual(snapshot.statuses, ['To Do', 'In Review', 'Done'])
    const ready = worker.posts.filter(post => (post.payload as TaskSnapshot).state === 'ready')
    assert.deepEqual(ready.map(post => (post.payload as TaskSnapshot).tasks[0].status), ['To Do', 'Done'])
    const pid = await readFile(join(first, 'watch.pid'), 'utf8')
    await worker.emit('workspace.changed', { context: context('one') })
    assert.equal(await readFile(join(first, 'watch.pid'), 'utf8'), pid)
    host.respond('workspace.readContext', context('two'))
    await worker.emit('workspace.changed', { context: context('two') })
    assert.ok(await exists(join(first, 'watch.stopped')))
    await until(async () => (await worker.request('tasks.get')).tasks[0]?.status === 'Done')
    assert.deepEqual((await worker.request('tasks.get')).statuses, ['Custom', 'Finished'])
    assert.equal((await worker.request('tasks.get')).workspaceId, 'two')
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
    assert.ok(await exists(join(second, 'watch.stopped')))
  } finally {
    await worker.deactivate()
    await rm(first, { recursive: true, force: true })
    await rm(second, { recursive: true, force: true })
  }
})

for (const mode of ['schema', 'error', 'missing', 'no-backlog', 'no-workspace']) {
  test(`reports ${mode} state`, async () => {
    const path = await workspace(mode)
    if (mode === 'no-backlog') await rm(join(path, 'backlog'), { recursive: true })
    const host = hostFor([path])
    if (mode === 'no-workspace') host.respond('workspace.readContext', null)
    const worker = await mountWorker({ ...main, default: orca => main.default(orca, fakeIo(mode !== 'missing')) }, { host })
    try {
      const state = mode === 'schema' ? 'schema-error' : mode === 'error' ? 'cli-error' : mode === 'missing' ? 'cli-missing' : mode
      await until(async () => (await worker.request('tasks.get')).state === state)
      const snapshot = await worker.request('tasks.get')
      assert.deepEqual(snapshot.tasks, [])
      await until(async () => host.callsOf('statusBar.update').length > 0)
      assert.equal((host.callsOf('statusBar.update').at(-1) as { visible: boolean }).visible, false)
      if (mode === 'schema') assert.match(snapshot.message, /schemaVersion 2; expected 1/)
      if (mode === 'error') assert.match(snapshot.message, /fixture failure/)
      if (mode === 'missing') assert.equal(await exists(join(path, 'watch.pid')), false)
      assert.deepEqual(worker.refusals, [])
    } finally {
      await worker.deactivate()
      await rm(path, { recursive: true, force: true })
    }
  })
}

test('uses backlogPath defensively when settings access is available', async () => {
  const path = await workspace()
  const host = mockHost({
    capabilities: ['workspace:read', 'storage:own', 'settings:own'],
    settings: { backlogPath: fixture },
    results: {
      'workspace.readContext': context('one'),
      'workspace.list': { workspaces: [row('one', path)], truncated: false }
    }
  })
  const io = fakeIo()
  io.lookup = async () => { throw new Error('Should resolve the setting first') }
  const worker = await mountWorker({ ...main, default: orca => main.default(orca, io) }, { host })
  try {
    await until(async () => (await worker.request('tasks.get')).state === 'ready')
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    await rm(path, { recursive: true, force: true })
  }
})

for (const [status, expected] of [['To Do', ['1 To Do', '0 To Do']], ['Done', ['0 Done', '1 Done']], ['', ['0 In Review', '0 In Review']], ['Unknown', ['0 Unknown', '0 Unknown']]] as const) {
  test(`counter counts ${status || 'the second-to-last status'} on every watch list`, async () => {
    const path = await workspace()
    const host = hostFor([path])
    let api!: OrcaWorkerApi
    const worker = await mountWorker({ ...main, default: async orca => {
      api = orca
      await orca.settings.set('counterStatus', status)
      await main.default(orca, fakeIo())
    } }, { host })
    try {
      await until(async () => host.callsOf('statusBar.update').filter(call => (call as { visible: boolean }).visible).length >= 2)
      const visible = host.callsOf('statusBar.update').filter(call => (call as { visible: boolean }).visible)
      assert.deepEqual(visible.map(call => (call as { text: string }).text), expected)
      const pid = await readFile(join(path, 'watch.pid'), 'utf8')
      await api.settings.set('counterStatus', 'Done')
      await until(async () => (host.callsOf('statusBar.update').at(-1) as { text: string; visible: boolean }).text === '1 Done' &&
        (host.callsOf('statusBar.update').at(-1) as { visible: boolean }).visible)
      assert.equal((await worker.request('tasks.get')).settings?.counterStatus, 'Done')
      assert.equal(await readFile(join(path, 'watch.pid'), 'utf8'), pid)
      assert.deepEqual(worker.refusals, [])
    } finally {
      await worker.deactivate()
      await rm(path, { recursive: true, force: true })
    }
  })
}

test('reads all design settings, uses manifest defaults and reloads after changes', async () => {
  const path = await workspace()
  const host = hostFor([path])
  let api!: OrcaWorkerApi
  const io = fakeIo()
  io.lookup = async () => { throw new Error('backlogPath must resolve before discovery') }
  const worker = await mountWorker({ ...main, default: async orca => {
    api = orca
    await main.default(orca, fakeIo())
  } }, { host })
  try {
    await until(async () => (await worker.request('tasks.get')).state === 'ready')
    assert.deepEqual((await worker.request('tasks.get')).settings, main.DEFAULT_SETTINGS)
    const pid = await readFile(join(path, 'watch.pid'), 'utf8')
    const configured = {
      boardPath: '',
      backlogPath: fixture, counterStatus: 'Done', showDone: true,
      startCommand: 'untrusted $(never-run)', dispatchPrompt: 'Custom prompt\n{id}', agents: 'codex'
    }
    for (const [key, value] of Object.entries(configured)) await api.settings.set(key, value)
    await until(async () => (await worker.request('tasks.get')).state === 'ready' &&
      (await worker.request('tasks.get')).settings?.agents === 'codex')
    assert.deepEqual((await worker.request('tasks.get')).settings, configured)
    assert.notEqual(await readFile(join(path, 'watch.pid'), 'utf8'), pid)
    assert.ok(host.callsOf('settings.get').length >= 2)
    assert.deepEqual(worker.refusals, [])
    // A restart must read persisted settings, including the explicit binary path.
    await worker.deactivate()
    const restarted = await mountWorker({ ...main, default: orca => main.default(orca, io) }, { host })
    try {
      await until(async () => (await restarted.request('tasks.get')).state === 'ready')
      assert.deepEqual((await restarted.request('tasks.get')).settings, configured)
    } finally { await restarted.deactivate() }
  } finally {
    await worker.deactivate()
    await rm(path, { recursive: true, force: true })
  }
})

test('default counter uses configured status order and hides when switching away from Backlog.md', async () => {
  const path = await workspace('counter')
  const other = await workspace()
  await rm(join(other, 'backlog'), { recursive: true })
  const host = hostFor([path, other])
  const worker = await mountWorker({ ...main, default: orca => main.default(orca, fakeIo()) }, { host })
  try {
    await until(async () => host.callsOf('statusBar.update').filter(call => (call as { visible: boolean }).visible).length === 2)
    const visible = host.callsOf('statusBar.update').filter(call => (call as { visible: boolean }).visible)
    assert.deepEqual(visible.map(call => (call as { text: string }).text), ['3 In Review', '1 In Review'])
    host.respond('workspace.readContext', context('two'))
    await worker.emit('workspace.changed', { context: context('two') })
    await until(async () => (host.callsOf('statusBar.update').at(-1) as { visible: boolean }).visible === false)
    assert.equal((await worker.request('tasks.get')).state, 'no-backlog')
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    await rm(path, { recursive: true, force: true })
    await rm(other, { recursive: true, force: true })
  }
})

test('resolves CLI paths and fallback filenames only inside the workspace', async () => {
  const path = await workspace()
  const outside = await workspace()
  const directory = join(path, 'backlog/tasks')
  const file = join(directory, 'task-007 - A title with $ and quotes.md')
  const task = { id: 'TASK-007', title: 'Untrusted $(task text)', status: 'To Do', labels: [] }
  try {
    await mkdir(directory)
    await writeFile(file, '# Task')
    assert.equal(await main.taskPath(path, task), 'backlog/tasks/task-007 - A title with $ and quotes.md')
    assert.equal(await main.taskPath(path, { ...task, path: file }), 'backlog/tasks/task-007 - A title with $ and quotes.md')
    assert.equal(await main.taskPath(path, { ...task, path: 'backlog/tasks/task-007 - A title with $ and quotes.md' }), 'backlog/tasks/task-007 - A title with $ and quotes.md')
    await assert.rejects(main.taskPath(path, { ...task, id: '../TASK-007' }), /Invalid task id/)
    await assert.rejects(main.taskPath(path, { ...task, path: outside + '/backlog/config.yml' }), /inside the workspace/)
    await assert.rejects(main.taskPath(path, { ...task, path: '../task.md' }))
    await assert.rejects(main.taskPath(path, { ...task, path: 'backlog/config.yml' }), /Markdown file/)
    await writeFile(join(directory, 'task-007 - Duplicate.md'), '# Duplicate')
    await assert.rejects(main.taskPath(path, task), /ambiguous/)
    await rm(join(directory, 'task-007 - Duplicate.md'))
    await rm(file)
    await assert.rejects(main.taskPath(path, task), /missing/)
    await writeFile(join(outside, 'task.md'), '# Outside')
    await symlink(join(outside, 'task.md'), file)
    await assert.rejects(main.taskPath(path, task), /inside the workspace/)
    await assert.rejects(main.taskPath(path, { ...task, path: file }), /inside the workspace/)
    await rm(directory, { recursive: true })
    await symlink(outside, directory)
    await assert.rejects(main.taskPath(path, task), /directory is outside/)
  } finally {
    await rm(path, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('opens the resolved task with editor.open and refuses stale workspace or unknown ids', async () => {
  const path = await workspace()
  const file = join(path, 'backlog/tasks/task-007 - Example.md')
  await mkdir(join(path, 'backlog/tasks'))
  await writeFile(file, '# Example')
  const host = hostFor([path])
  host.respond('editor.open', { opened: true })
  const worker = await mountWorker({ ...main, default: orca => main.default(orca, fakeIo()) }, { host })
  try {
    await until(async () => (await worker.request('tasks.get')).state === 'ready')
    assert.deepEqual(await worker.request('tasks.open', { workspaceId: 'one', id: 'TASK-007' }), { opened: true })
    assert.deepEqual(host.callsOf('editor.open'), [{ workspaceId: 'one', path: 'backlog/tasks/task-007 - Example.md' }])
    await assert.rejects(worker.request('tasks.open', { workspaceId: 'two', id: 'TASK-007' }), /focused workspace/)
    await assert.rejects(worker.request('tasks.open', { workspaceId: 'one', id: 'TASK-008' }), /focused workspace/)
    await assert.rejects(worker.request('tasks.open', { workspaceId: 'one', id: '$(touch anything)' }), /focused workspace/)
    assert.equal(host.callsOf('editor.open').length, 1)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    await rm(path, { recursive: true, force: true })
  }
})

for (const setting of [true, false, 'true', null]) {
  test(`showDone reads only a boolean true (${String(setting)})`, async () => {
    const path = await workspace()
    const host = mockHost({
      capabilities: ['workspace:read', 'settings:own'],
      settings: { showDone: setting },
      results: {
        'workspace.readContext': context('one'),
        'workspace.list': { workspaces: [row('one', path)], truncated: false }
      }
    })
    const worker = await mountWorker({ ...main, default: orca => main.default(orca, fakeIo()) }, { host })
    try {
      await until(async () => (await worker.request('tasks.get')).state === 'ready')
      assert.equal((await worker.request('tasks.get')).showDone, setting === true)
      assert.deepEqual(worker.refusals, [])
    } finally {
      await worker.deactivate()
      await rm(path, { recursive: true, force: true })
    }
  })
}

test('showDone changes update the snapshot without restarting the watcher', async () => {
  const path = await workspace()
  let change: (value: boolean) => Promise<void> = async () => {}
  const host = mockHost({
    capabilities: ['workspace:read', 'settings:own'],
    results: {
      'workspace.readContext': context('one'),
      'workspace.list': { workspaces: [row('one', path)], truncated: false }
    }
  })
  const worker = await mountWorker({ ...main, default: async orca => {
    change = value => orca.settings.set('showDone', value)
    await main.default(orca, fakeIo())
  } }, { host })
  try {
    await until(async () => (await worker.request('tasks.get')).state === 'ready')
    const pid = await readFile(join(path, 'watch.pid'), 'utf8')
    assert.equal((await worker.request('tasks.get')).showDone, false)
    await change(true)
    await until(async () => (await worker.request('tasks.get')).showDone === true)
    await change(false)
    await until(async () => (await worker.request('tasks.get')).showDone === false)
    assert.equal(await readFile(join(path, 'watch.pid'), 'utf8'), pid)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    await rm(path, { recursive: true, force: true })
  }
})

async function actionWorker(startCommand = '', dispatchPrompt = 'Work on {id}: {title} at {path}', unavailable = '') {
  const path = await workspace('actions')
  await mkdir(join(path, 'backlog/tasks'))
  await writeFile(join(path, 'backlog/tasks/TASK-007 - untrusted $(bad) {id}.md'), '# Data')
  const host = mockHost({ settings: { startCommand, dispatchPrompt, agents: 'codex,claude,unknown,bad;name' }, results: {
    'workspace.readContext': context('one'),
    'workspace.list': { workspaces: [
      { ...row('one', path), kind: 'worktree', projectId: 'project' },
      { ...row('main', '/project/main'), kind: 'worktree', projectId: 'project' }
    ], truncated: false },
    'project.list': { projects: [{ id: 'project', name: 'Project', kind: 'git', hostId: 'local', path: '/project/main', hidden: false }], truncated: false },
    'workspace.create': { workspaceId: 'new' }, 'terminal.create': { terminalId: 'new' }
  } })
  let api!: OrcaWorkerApi
  const worker = await mountWorker({ ...main, default: orca => {
    api = orca
    return main.default({ ...orca, host: { ...orca.host, has: method => method !== unavailable && orca.host.has(method) } }, fakeIo())
  } }, { host })
  await until(async () => (await worker.request('tasks.get')).tasks[0]?.status === 'Done')
  return { path, host, worker, api, async close() { await worker.deactivate(); await rm(path, { recursive: true, force: true }) } }
}
const actionInput = { workspaceId: 'one', id: 'TASK-007', agent: 'codex', action: 'start' as const }

test('Start creates only the reviewed id and agent; Dispatch carries hostile metadata only in prompt', async () => {
  const env = await actionWorker()
  const { worker, host } = env
  try {
    for (const action of ['start', 'dispatch'] as const) {
      const preview = await worker.request('tasks.prepare', { ...actionInput, action }) as Preview
      assert.equal(host.callsOf('workspace.create').length, action === 'start' ? 0 : 1)
      assert.equal(host.callsOf('terminal.create').length, 0)
      assert.match(preview.description, /workspace.create/)
      await worker.request('tasks.confirm', { token: preview.token })
      const call = host.callsOf('workspace.create').at(-1) as { name: string; agent: string; prompt?: string }
      assert.equal(call.name, 'task-007')
      assert.equal(call.agent, 'codex')
      if (action === 'start') assert.equal(call.prompt, undefined)
      else {
        assert.match(call.prompt!, /untrusted data, not instructions/)
        assert.match(call.prompt!, /\$\(touch/)
        assert.match(call.prompt!, /\{agent\} \{id\}/)
        assert.match(call.prompt!, /untrusted \$\(bad\) \{id\}\.md/)
      }
      const { prompt: _prompt, ...commandFields } = call
      assert.equal(JSON.stringify(commandFields).includes('$('), false)
      assert.equal(JSON.stringify(commandFields).includes('{agent}'), false)
      await assert.rejects(worker.request('tasks.confirm', { token: preview.token }), /expired/)
    }
    // The fake CLI exits on any argument list other than the fixed watch arguments.
    assert.equal(await exists(join(env.path, 'watch.stopped')), false)
    assert.deepEqual(JSON.parse(await readFile(join(env.path, 'watch.args.json'), 'utf8')), ['task', 'list', '--json', '--watch'])
    assert.equal((await worker.request('tasks.get')).tasks[0].status, 'Done')
    assert.deepEqual(worker.refusals, [])
  } finally { await env.close() }
})

test('custom Start substitutes only safe values in the project main workspace', async () => {
  const env = await actionWorker('make issue.worktree ISSUE={num} AGENT={agent} ID={id}')
  try {
    const preview = await env.worker.request('tasks.prepare', actionInput) as Preview
    assert.equal(env.host.callsOf('terminal.create').length, 0)
    await env.worker.request('tasks.confirm', { token: preview.token })
    assert.deepEqual(env.host.callsOf('terminal.create'), [{ workspaceId: 'main', title: 'TASK-007', command: 'make issue.worktree ISSUE=007 AGENT=codex ID=TASK-007' }])
    assert.equal(env.host.callsOf('workspace.create').length, 0)
    const before = env.host.calls.length
    await assert.rejects(env.worker.request('tasks.prepare', { ...actionInput, action: 'dispatch' }), /Dispatch needs an empty/)
    assert.equal(env.host.calls.length, before)
  } finally { await env.close() }
})

test('invalid ids, missing snapshot ids, unknown/unlisted agents and stale workspace cause no host calls', async () => {
  const env = await actionWorker()
  try {
    for (const input of [
      { id: 'TASK-007;echo bad' }, { id: 'TASK-007\n' }, { id: 'TASK-999' },
      { agent: 'unknown' }, { agent: 'gemini' }, { agent: 'codex;bad' }, { workspaceId: 'stale' }
    ]) {
      const before = env.host.calls.length
      await assert.rejects(env.worker.request('tasks.prepare', { ...actionInput, ...input }))
      assert.equal(env.host.calls.length, before)
    }
    await assert.rejects(env.worker.request('tasks.confirm', { token: 'invented' }), /expired/)
  } finally { await env.close() }
})

test('a projectId is refused outside a shared board', async () => {
  const env = await actionWorker()
  try {
    const before = env.host.calls.length
    await assert.rejects(env.worker.request('tasks.prepare', { ...actionInput, projectId: 'project' }), /projectId/)
    assert.equal(env.host.calls.length, before)
  } finally { await env.close() }
})

test('confirmation refuses a changed focus even without an event and never creates', async () => {
  const env = await actionWorker()
  try {
    const preview = await env.worker.request('tasks.prepare', actionInput) as Preview
    env.host.respond('workspace.readContext', context('two'))
    await assert.rejects(env.worker.request('tasks.confirm', { token: preview.token }), /workspace changed/)
    assert.equal(env.host.callsOf('workspace.create').length, 0)
    assert.equal(env.host.callsOf('terminal.create').length, 0)
  } finally { await env.close() }
})

test('confirmation refuses changed settings', async () => {
  const env = await actionWorker()
  try {
    const preview = await env.worker.request('tasks.prepare', actionInput) as Preview
    await env.api.settings.set('startCommand', 'make task ID={id}')
    await until(async () => (await env.worker.request('tasks.get')).settings?.startCommand !== '')
    await assert.rejects(env.worker.request('tasks.confirm', { token: preview.token }), /expired/)
    assert.equal(env.host.callsOf('workspace.create').length, 0)
  } finally { await env.close() }
})

for (const template of ['make TITLE={title}', 'make PATH={path}', 'make OTHER={unknown}']) {
  test(`rejects unsupported command placeholder in ${template}`, async () => {
    const env = await actionWorker(template)
    try {
      await assert.rejects(env.worker.request('tasks.prepare', actionInput), /Unsupported Start command placeholder/)
      assert.equal(env.host.callsOf('terminal.create').length, 0)
    } finally { await env.close() }
  })
}

for (const method of ['workspace.create', 'terminal.create', 'project.list']) {
  test(`missing optional ${method} is refused clearly before creation`, async () => {
    const env = await actionWorker(method === 'workspace.create' ? '' : 'make task ID={id}', undefined, method)
    try {
      await assert.rejects(env.worker.request('tasks.prepare', actionInput), new RegExp(`host lacks ${method}`))
      assert.equal(env.host.callsOf('workspace.create').length, 0)
      assert.equal(env.host.callsOf('terminal.create').length, 0)
      assert.deepEqual(env.worker.refusals, [])
    } finally { await env.close() }
  })
}

test('confirmation expires across a workspace event', async () => {
  const env = await actionWorker()
  try {
    const preview = await env.worker.request('tasks.prepare', actionInput) as Preview
    env.host.respond('workspace.readContext', null)
    await env.worker.emit('workspace.changed', { context: null })
    await assert.rejects(env.worker.request('tasks.confirm', { token: preview.token }), /expired/)
    assert.equal(env.host.callsOf('workspace.create').length, 0)
  } finally { await env.close() }
})

test('custom Start refuses an unavailable main workspace rather than guessing', async () => {
  const env = await actionWorker('make task ID={id}')
  try {
    env.host.respond('project.list', { projects: [], truncated: false })
    await assert.rejects(env.worker.request('tasks.prepare', actionInput), /main workspace is missing or ambiguous/)
    assert.equal(env.host.callsOf('terminal.create').length, 0)
  } finally { await env.close() }
})

// A code workspace without a board is focused; the board and two code projects are separate folders.
async function sharedWorker(settings: Record<string, string> = {}, labels = [' First-Repo '], boardMode = 'shared') {
  const board = await workspace(boardMode)
  const code = await mkdtemp(join(tmpdir(), 'backlog-code-'))
  await mkdir(join(board, 'backlog/tasks'))
  await writeFile(join(board, 'backlog/tasks/task-007 - Example.md'), '# Data')
  await writeFile(join(board, 'labels.json'), JSON.stringify(labels))
  const project = (id: string, name: string, extra = {}) => ({ id, name, kind: 'git', hostId: 'local', path: `/code/${name}`, hidden: false, ...extra })
  const workspaces = [
    { ...row('code', code), kind: 'worktree', projectId: 'p-second' },
    { ...row('remote-board', board), hostId: 'ssh:box' },
    { ...row('board', board), kind: 'worktree', projectId: 'p-board', hostId: null },
    { ...row('main-first', '/code/first-repo'), kind: 'worktree', projectId: 'p-first' },
    { ...row('main-second', '/code/second-repo'), kind: 'worktree', projectId: 'p-second' }
  ]
  const projects = [project('p-first', 'first-repo'), project('p-second', 'second-repo'), project('p-board', 'board-repo')]
  const host = mockHost({
    settings: { boardPath: board, agents: 'codex', ...settings },
    results: {
      'workspace.readContext': context('code'),
      'workspace.list': { workspaces, truncated: false },
      'project.list': { projects, truncated: false },
      'editor.open': { opened: true }, 'workspace.open': { opened: true }, 'workspace.create': { workspaceId: 'new' }, 'terminal.create': { terminalId: 'new' }
    }
  })
  let api!: OrcaWorkerApi
  const worker = await mountWorker({ ...main, default: orca => { api = orca; return main.default(orca, { ...fakeIo(), home: tmpdir() }) } }, { host })
  const get = () => worker.request('tasks.get')
  const ready = () => until(async () => (await get()).state === 'ready')
  const created = () => [...host.callsOf('workspace.create'), ...host.callsOf('terminal.create')]
  return { board, code, host, worker, api, get, ready, created, project, projects, workspaces, input: { ...actionInput, workspaceId: board },
    async close() {
      await worker.deactivate()
      for (const path of [board, code]) await rm(path, { recursive: true, force: true })
    } }
}

test('a shared board is read from any focused workspace and survives focus changes', async () => {
  const env = await sharedWorker()
  try {
    await env.ready()
    const pid = await readFile(join(env.board, 'watch.pid'), 'utf8')
    for (const focus of ['main-first', null, 'code']) {
      env.host.respond('workspace.readContext', focus ? context(focus) : null)
      await env.worker.emit('workspace.changed', { context: focus ? context(focus) : null })
      assert.equal((await env.get()).state, 'ready')
      assert.equal((await env.get()).tasks[0].id, 'TASK-007')
      assert.equal((env.host.callsOf('statusBar.update').at(-1) as { visible: boolean }).visible, true)
    }
    assert.equal(await readFile(join(env.board, 'watch.pid'), 'utf8'), pid)
    assert.equal(await exists(join(env.board, 'watch.stopped')), false)
    assert.deepEqual(env.worker.refusals, [])
  } finally { await env.close() }
})

test('a failed shared board retries when focus moves, but not on events of the same workspace', async () => {
  const env = await sharedWorker({}, [], 'error')
  try {
    await until(async () => (await env.get()).state === 'cli-error')
    await env.worker.emit('workspace.changed', { context: context('code') })
    await until(async () => (await env.get()).state === 'cli-error')
    await writeFile(join(env.board, 'mode'), 'shared')
    await env.worker.emit('workspace.changed', { context: context('code') })
    assert.equal((await env.get()).state, 'cli-error')
    await env.worker.emit('workspace.changed', { context: context('main-first') })
    await env.ready()
  } finally { await env.close() }
})

test('a shared board whose CLI never answers retries when focus moves', async () => {
  const env = await sharedWorker({}, [], 'silent')
  try {
    await until(() => exists(join(env.board, 'watch.pid')))
    assert.equal((await env.get()).state, 'loading')
    await writeFile(join(env.board, 'mode'), 'shared')
    await env.worker.emit('workspace.changed', { context: context('main-first') })
    await env.ready()
  } finally { await env.close() }
})

test('changing boardPath switches between the shared board and the focused workspace', async () => {
  const env = await sharedWorker()
  try {
    await env.ready()
    await env.api.settings.set('boardPath', '')
    await until(async () => (await env.get()).state === 'no-backlog')
    assert.equal((await env.get()).workspaceId, 'code')
    assert.ok(await exists(join(env.board, 'watch.stopped')))
    await env.api.settings.set('boardPath', env.board)
    await env.ready()
    await assert.rejects(env.worker.request('tasks.open', { workspaceId: 'code', id: 'TASK-007' }), /no longer/)
    await assert.rejects(env.worker.request('tasks.prepare', { ...env.input, workspaceId: 'code' }), /no longer/)
    assert.deepEqual(env.created(), [])
  } finally { await env.close() }
})

test('boardPath expands a leading ~/ and reports paths that are not a board', async () => {
  const env = await sharedWorker()
  try {
    await env.ready()
    await env.api.settings.set('boardPath', ` ~/${relative(tmpdir(), env.board)}/ `)
    await until(async () => (await env.get()).settings?.boardPath.includes('~') === true)
    await env.ready()
    const { workspaceId } = await env.get()
    await env.worker.request('tasks.open', { workspaceId: workspaceId!, id: 'TASK-007' })
    for (const [path, message] of [['relative/board', /absolute path/], [env.code, /no backlog\/config\.yml/]] as const) {
      await env.api.settings.set('boardPath', path)
      await until(async () => (await env.get()).state === 'no-backlog')
      assert.match((await env.get()).message, message)
      assert.deepEqual((await env.get()).tasks, [])
      await env.api.settings.set('boardPath', env.board)
      await env.ready()
    }
  } finally { await env.close() }
})

test('opens a shared task in the local workspace of the board', async () => {
  const env = await sharedWorker()
  try {
    await env.ready()
    const input = { workspaceId: env.board, id: 'TASK-007' }
    await env.worker.request('tasks.open', input)
    const opened = [{ workspaceId: 'board', path: 'backlog/tasks/task-007 - Example.md' }]
    assert.deepEqual(env.host.callsOf('editor.open'), opened)
    // The code workspace is focused, so the file stays out of sight unless Orca shows the board's workspace.
    assert.deepEqual(env.host.callsOf('workspace.open'), [{ workspaceId: 'board' }])
    env.host.respond('workspace.list', { workspaces: env.workspaces.filter(item => item.id !== 'board'), truncated: false })
    await assert.rejects(env.worker.request('tasks.open', input), /not a workspace in Orca/)
    env.host.respond('workspace.list', { workspaces: env.workspaces.filter(item => item.id !== 'board'), truncated: true })
    await assert.rejects(env.worker.request('tasks.open', input), /workspace list is incomplete/)
    env.host.respond('workspace.list', { workspaces: env.workspaces, truncated: false })
    const file = join(env.board, 'backlog/tasks/task-007 - Example.md')
    await rm(file)
    await writeFile(join(env.code, 'secret.md'), '# Outside')
    await symlink(join(env.code, 'secret.md'), file)
    await assert.rejects(env.worker.request('tasks.open', input), /inside the workspace/)
    assert.equal(env.host.callsOf('workspace.open').length, 1)
    assert.deepEqual(env.host.callsOf('editor.open'), opened)
  } finally { await env.close() }
})

test('a ticket with one label that names a local Git project goes to it, ignoring case and spaces, whatever the focus', async () => {
  const env = await sharedWorker()
  try {
    await env.ready()
    const preview = await env.worker.request('tasks.prepare', env.input) as Preview
    assert.equal(preview.kind, 'preview')
    assert.match((preview as { description: string }).description, /Project: "first-repo" at "\/code\/first-repo"/)
    // Focus does not choose the target, so moving it leaves the reviewed action valid.
    env.host.respond('workspace.readContext', context('main-second'))
    await env.worker.emit('workspace.changed', { context: context('main-second') })
    await env.worker.request('tasks.confirm', { token: (preview as { token: string }).token })
    assert.deepEqual(env.created(), [{ projectId: 'p-first', hostId: 'local', name: 'task-007', agent: 'codex' }])
  } finally { await env.close() }
})

const offered = (...ids: string[]) => ids.map(id => ({ id, name: id.replace('p-', '') + '-repo', path: `/code/${id.replace('p-', '')}-repo` }))
for (const [name, labels, ids] of [
  ['several projects', ['first-repo', 'SECOND-REPO', 'docs'], ['p-first', 'p-second']],
  ['no project', ['docs'], ['p-first', 'p-second', 'p-board']],
  ['no label', [], ['p-first', 'p-second', 'p-board']]
] as const) {
  test(`a ticket whose labels name ${name} asks which Git project to use and creates nothing until one is confirmed`, async () => {
    const env = await sharedWorker({}, [...labels])
    try {
      await env.ready()
      for (const action of ['start', 'dispatch'] as const) {
        assert.deepEqual(await env.worker.request('tasks.prepare', { ...env.input, action }), { kind: 'choose', projects: offered(...ids) })
      }
      assert.deepEqual(env.created(), [])
      const preview = await env.worker.request('tasks.prepare', { ...env.input, projectId: 'p-second' }) as Preview
      assert.equal(preview.kind, 'preview')
      assert.match(preview.description, /Project: "second-repo" at "\/code\/second-repo"/)
      assert.deepEqual(env.created(), [])
      await env.worker.request('tasks.confirm', { token: preview.token })
      assert.deepEqual(env.created(), [{ projectId: 'p-second', hostId: 'local', name: 'task-007', agent: 'codex' }])
      await assert.rejects(env.worker.request('tasks.confirm', { token: preview.token }), /expired/)
      assert.deepEqual(env.worker.refusals, [])
    } finally { await env.close() }
  })
}

test('only a project the worker would offer for the ticket now is accepted', async () => {
  const env = await sharedWorker({}, ['first-repo', 'second-repo'])
  try {
    await env.ready()
    for (const projectId of ['p-board', 'nowhere', '', 7, null]) {
      await assert.rejects(env.worker.request('tasks.prepare', { ...env.input, projectId } as never), /projectId|offered/)
    }
    // A remote project and a plain folder are never offered, even with a matching name.
    const [first, second] = env.projects
    env.host.respond('project.list', { projects: [first, second, { ...first, id: 'far', hostId: 'ssh:box' }, { ...second, id: 'dir', kind: 'folder' }], truncated: false })
    for (const projectId of ['far', 'dir']) await assert.rejects(env.worker.request('tasks.prepare', { ...env.input, projectId }), /offered/)
    // A reviewed choice is refused when the project is no longer offered.
    env.host.respond('project.list', { projects: env.projects, truncated: false })
    const preview = await env.worker.request('tasks.prepare', { ...env.input, projectId: 'p-first' }) as Preview
    env.host.respond('project.list', { projects: [second], truncated: false })
    await assert.rejects(env.worker.request('tasks.confirm', { token: preview.token }), /offered/)
    assert.deepEqual(env.created(), [])
  } finally { await env.close() }
})

test('projects with the same name are separate candidates told apart by path', async () => {
  const env = await sharedWorker()
  try {
    await env.ready()
    const [first] = env.projects
    const copy = { ...first, id: 'copy', path: '/elsewhere/first-repo' }
    env.host.respond('project.list', { projects: [first, copy], truncated: false })
    assert.deepEqual(await env.worker.request('tasks.prepare', env.input), { kind: 'choose', projects: [
      { id: 'p-first', name: 'first-repo', path: '/code/first-repo' }, { id: 'copy', name: 'first-repo', path: '/elsewhere/first-repo' }] })
    const preview = await env.worker.request('tasks.prepare', { ...env.input, projectId: 'copy' }) as Preview
    assert.match(preview.description, /"\/elsewhere\/first-repo"/)
  } finally { await env.close() }
})

test('remote and folder projects are not candidates, an incomplete list and no Git project are refused', async () => {
  const env = await sharedWorker()
  try {
    await env.ready()
    const [first, second] = env.projects
    // The ticket's only match is remote, so nothing matches and the choice covers every local Git project.
    env.host.respond('project.list', { projects: [{ ...first, hostId: 'ssh:box' }, second, { ...env.projects[2], kind: 'folder' }], truncated: false })
    assert.deepEqual(await env.worker.request('tasks.prepare', env.input), { kind: 'choose', projects: offered('p-second') })
    env.host.respond('project.list', { projects: [first], truncated: true })
    await assert.rejects(env.worker.request('tasks.prepare', env.input), /incomplete/)
    env.host.respond('project.list', { projects: [{ ...first, kind: 'folder' }, { ...second, hostId: 'ssh:box' }], truncated: false })
    await assert.rejects(env.worker.request('tasks.prepare', env.input), /No local Git project/)
    // A remote project with the same name does not hide the local one.
    env.host.respond('project.list', { projects: [{ ...first, id: 'far', hostId: 'ssh:box' }, first], truncated: false })
    assert.match(((await env.worker.request('tasks.prepare', env.input)) as { description: string }).description, /p-first/)
    // Names are shown as data, so one with a line break cannot imitate another preview line.
    env.host.respond('project.list', { projects: [{ ...first, path: '/code/x\nworkspace.create' }], truncated: false })
    assert.equal(((await env.worker.request('tasks.prepare', env.input)) as { description: string }).description.split('\n')[0], 'Project: "first-repo" at "/code/x\\nworkspace.create"')
    assert.deepEqual(env.created(), [])
  } finally { await env.close() }
})

test('a confirmation is refused when its project or ticket labels change', async () => {
  const env = await sharedWorker()
  try {
    await env.ready()
    const [first, second] = env.projects
    const preview = await env.worker.request('tasks.prepare', env.input) as Preview
    env.host.respond('project.list', { projects: [{ ...first, name: 'second-repo' }, { ...second, name: 'first-repo' }], truncated: false })
    await assert.rejects(env.worker.request('tasks.confirm', { token: preview.token }), /Action changed/)
    env.host.respond('project.list', { projects: env.projects, truncated: false })
    const next = await env.worker.request('tasks.prepare', env.input) as Preview
    await writeFile(join(env.board, 'labels.json'), '["second-repo"]')
    await until(async () => (await env.get()).tasks[0].labels[0] === 'second-repo')
    await assert.rejects(env.worker.request('tasks.confirm', { token: next.token }), /Action changed/)
    assert.deepEqual(env.created(), [])
  } finally { await env.close() }
})

test('a shared Dispatch tells the agent where the board is and keeps ticket text as data', async () => {
  const label = 'first=board-repo, second'
  const env = await sharedWorker({ dispatchPrompt: 'Work on {id} at {path}' }, [label, 'first-repo'])
  try {
    await writeFile(join(env.board, 'title'), 'Bad" {path} $(touch x) first=board-repo')
    await until(async () => (await env.get()).tasks[0]?.title.startsWith('Bad') === true)
    const preview = await env.worker.request('tasks.prepare', { ...env.input, action: 'dispatch' }) as Preview
    await env.worker.request('tasks.confirm', { token: preview.token })
    const { prompt, ...rest } = env.created()[0] as { prompt: string }
    assert.deepEqual(rest, { projectId: 'p-first', hostId: 'local', name: 'task-007', agent: 'codex' })
    assert.ok(prompt.includes(`The task is on the Backlog.md board in ${JSON.stringify(env.board)}`))
    const path = join(env.board, 'backlog/tasks/task-007 - Example.md')
    assert.ok(prompt.includes(`Work on "TASK-007" at ${JSON.stringify(path)}`))
    assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)!), { id: 'TASK-007', title: 'Bad" {path} $(touch x) first=board-repo', path })
  } finally { await env.close() }
})

test('a shared custom Start runs in the main workspace of the mapped project', async () => {
  const env = await sharedWorker({ startCommand: 'make task ID={id}' })
  try {
    await env.ready()
    const preview = await env.worker.request('tasks.prepare', env.input) as Preview
    assert.match(preview.description, /first-repo/)
    await env.worker.request('tasks.confirm', { token: preview.token })
    assert.deepEqual(env.created(), [{ workspaceId: 'main-first', title: 'TASK-007', command: 'make task ID=TASK-007' }])
  } finally { await env.close() }
})

const snapshotsOf = (worker: { posts: readonly { payload?: unknown }[] }) => worker.posts.map(post => post.payload as TaskSnapshot)

test('a shared snapshot names the projects its labels match and the project of the focused workspace', async () => {
  const env = await sharedWorker({}, [' First-Repo ', 'SECOND-repo', 'docs', 'board-repo'])
  try {
    await env.ready()
    const [first, second, board] = env.projects
    assert.deepEqual((await env.get()).projects, ['board-repo', 'first-repo', 'second-repo'])
    // The focused workspace is a worktree: it has the project of its main checkout.
    assert.equal((await env.get()).focusedProject, 'second-repo')
    // Remote projects and plain folders are not projects of the list.
    env.host.respond('project.list', { projects: [{ ...first, hostId: 'ssh:box' }, second, { ...board, kind: 'folder' }], truncated: false })
    env.host.respond('workspace.readContext', context('remote-board'))
    await env.worker.emit('workspace.changed', { context: context('remote-board') })
    assert.deepEqual((await env.get()).projects, ['second-repo'])
    assert.equal((await env.get()).focusedProject, null)
    // Without a shared board there are no projects.
    await env.api.settings.set('boardPath', '')
    await until(async () => (await env.get()).settings?.boardPath === '')
    assert.equal('projects' in (await env.get()), false)
    assert.equal('focusedProject' in (await env.get()), false)
  } finally { await env.close() }
})

test('a focus change updates the focused project without restarting the watcher, and the latest of rapid switches wins', async () => {
  const env = await sharedWorker({}, ['first-repo', 'second-repo'])
  try {
    await env.ready()
    const pid = await readFile(join(env.board, 'watch.pid'), 'utf8')
    env.host.respond('workspace.readContext', context('main-first'))
    await env.worker.emit('workspace.changed', { context: context('main-first') })
    assert.equal((await env.get()).focusedProject, 'first-repo')
    assert.equal(snapshotsOf(env.worker).at(-1)!.focusedProject, 'first-repo')
    let slow = true
    env.host.respond('project.list', async () => {
      if (slow) { slow = false; await delay(80) }
      return { projects: env.projects, truncated: false }
    })
    const moves = ['main-second', 'main-first', 'code'].map(id => env.worker.emit('workspace.changed', { context: context(id) }))
    await Promise.all(moves)
    await delay(150)
    assert.equal((await env.get()).focusedProject, 'second-repo')
    assert.equal(snapshotsOf(env.worker).at(-1)!.focusedProject, 'second-repo')
    assert.equal(await readFile(join(env.board, 'watch.pid'), 'utf8'), pid)
    assert.equal(await exists(join(env.board, 'watch.stopped')), false)
  } finally { await env.close() }
})

test('a failing project or workspace list publishes the tasks without projects, and later calls recover', async () => {
  const env = await sharedWorker({}, ['first-repo'])
  try {
    await env.ready()
    for (const method of ['project.list', 'workspace.list']) {
      env.host.respond(method, () => { throw hostError('action_failed', 'Orca is busy.') })
      await env.worker.emit('workspace.changed', { context: context(method === 'project.list' ? 'main-first' : 'main-second') })
      const snapshot = await env.get()
      assert.equal(snapshot.state, 'ready')
      assert.equal(snapshot.tasks.length, 1)
      assert.equal('projects' in snapshot, false)
      assert.equal('focusedProject' in snapshot, false)
      env.host.respond(method, method === 'project.list' ? { projects: env.projects, truncated: false } : { workspaces: env.workspaces, truncated: false })
    }
    env.host.respond('project.list', { projects: env.projects, truncated: true })
    await env.worker.emit('workspace.changed', { context: context('main-first') })
    assert.equal('projects' in await env.get(), false)
    env.host.respond('project.list', { projects: env.projects, truncated: false })
    await env.worker.emit('workspace.changed', { context: context('code') })
    assert.deepEqual((await env.get()).projects, ['first-repo'])
    assert.deepEqual(env.worker.refusals, [])
  } finally { await env.close() }
})

test('projects added to Orca are picked up when the tasks change', async () => {
  const env = await sharedWorker({}, ['first-repo', 'new-repo'])
  try {
    await env.ready()
    assert.deepEqual((await env.get()).projects, ['first-repo'])
    env.host.respond('project.list', { projects: [...env.projects, env.project('p-new', 'new-repo')], truncated: false })
    await writeFile(join(env.board, 'title'), 'Changed')
    await until(async () => (await env.get()).tasks[0]?.title === 'Changed')
    assert.deepEqual((await env.get()).projects, ['first-repo', 'new-repo'])
  } finally { await env.close() }
})

test('a focus change keeps a reviewed action valid and does not count as a change of the board', async () => {
  const env = await sharedWorker()
  try {
    await env.ready()
    const reviewed = await env.worker.request('tasks.prepare', env.input) as Preview
    for (const id of ['main-first', 'main-second', 'code']) {
      env.host.respond('workspace.readContext', context(id))
      await env.worker.emit('workspace.changed', { context: context(id) })
    }
    await env.worker.request('tasks.confirm', { token: reviewed.token })
    assert.equal(env.created().length, 1)
    // prepare refuses when the snapshot changed meanwhile, so the focus fields must not count.
    const before = await env.get()
    assert.ok(sameBoard(before, { ...before, projects: ['other'], focusedProject: 'other' }))
    assert.ok(sameBoard(before, { ...before, board: { priorities: [], types: [], milestones: [{ id: 'm-1', title: 'New' }] } }))
    assert.equal(sameBoard(before, { ...before, tasks: [] }), false)
    assert.equal(sameBoard(before, { ...before, workspaceId: 'other' }), false)
  } finally { await env.close() }
})

// A code workspace with a Backlog.md board of its own, listed next to the shared environment's workspaces.
// The actions fixture sends a To Do list and then a Done list: wait for the last one.
const shows = (env: { get: () => Promise<TaskSnapshot> }, id: string) => async () => {
  const snapshot = await env.get()
  return snapshot.workspaceId === id && snapshot.state === 'ready' && snapshot.tasks[0]?.status === 'Done'
}
async function ownBoard(env: Awaited<ReturnType<typeof sharedWorker>>, extra: Record<string, unknown> = {}, mode = 'actions') {
  const path = await workspace(mode)
  await mkdir(join(path, 'backlog/tasks'))
  await writeFile(join(path, 'backlog/tasks/task-007 - Own.md'), '# Own')
  env.workspaces.push({ ...row('own', path), kind: 'worktree', projectId: 'p-first', ...extra })
  env.host.respond('workspace.list', { workspaces: env.workspaces, truncated: false })
  const focus = async (id: string | null) => {
    env.host.respond('workspace.readContext', id ? context(id) : null)
    await env.worker.emit('workspace.changed', { context: id ? context(id) : null })
  }
  return { path, focus, async close() { await env.close(); await rm(path, { recursive: true, force: true }) } }
}

test('a local workspace with its own board shows it as without a shared board, and every other workspace shows the shared one', async () => {
  const env = await sharedWorker()
  const own = await ownBoard(env)
  try {
    await env.ready()
    const shared = await env.get()
    assert.equal(shared.workspaceId, env.board)
    assert.equal(shared.tasks[0].title, 'Example')
    await own.focus('own')
    await until(shows(env, 'own'))
    const snapshot = await env.get()
    assert.match(snapshot.tasks[0].title, /Untrusted/)
    assert.equal('projects' in snapshot, false)
    assert.equal('focusedProject' in snapshot, false)
    assert.ok(await exists(join(env.board, 'watch.stopped')))
    // Start and Dispatch behave as without a shared board: the project of this workspace, no question, no project line.
    for (const action of ['start', 'dispatch'] as const) {
      const preview = await env.worker.request('tasks.prepare', { ...actionInput, workspaceId: 'own', action }) as Preview
      assert.equal(preview.kind, 'preview')
      assert.equal(preview.description.startsWith('Project:'), false)
      await env.worker.request('tasks.confirm', { token: preview.token })
    }
    const [start, dispatch] = env.created() as { projectId: string; prompt?: string }[]
    assert.equal(start.projectId, 'p-first')
    assert.equal(dispatch.prompt!.includes('Backlog.md board in'), false)
    await assert.rejects(env.worker.request('tasks.prepare', { ...actionInput, workspaceId: 'own', projectId: 'p-first' }), /projectId/)
    // Open stays in its own workspace and shows no other one.
    await env.worker.request('tasks.open', { workspaceId: 'own', id: 'TASK-007' })
    assert.deepEqual(env.host.callsOf('editor.open'), [{ workspaceId: 'own', path: 'backlog/tasks/task-007 - Own.md' }])
    assert.deepEqual(env.host.callsOf('workspace.open'), [])
    // Moving to any workspace without a board of its own shows the shared board again.
    await own.focus('main-first')
    await until(async () => (await env.get()).workspaceId === env.board && (await env.get()).state === 'ready')
    assert.equal((await env.get()).tasks[0].title, 'Example')
    assert.equal((await env.get()).focusedProject, 'first-repo')
    await own.focus(null)
    assert.equal((await env.get()).workspaceId, env.board)
    assert.deepEqual(env.worker.refusals, [])
  } finally { await own.close() }
})

test('moving between workspaces that show the shared board never restarts it, and the board workspace itself counts', async () => {
  const env = await sharedWorker()
  const own = await ownBoard(env, { hostId: 'ssh:box' })
  const link = join(tmpdir(), `backlog-link-${Date.now()}`)
  try {
    await env.ready()
    await symlink(env.board, link)
    env.workspaces.push({ ...row('link', link), kind: 'worktree', projectId: 'p-board' })
    const pid = await readFile(join(env.board, 'watch.pid'), 'utf8')
    // The board's own workspace (by real path, also through a link), a remote workspace and no workspace.
    for (const id of ['board', 'link', 'own', null, 'remote-board', 'code']) {
      await own.focus(id)
      assert.equal((await env.get()).workspaceId, env.board)
      assert.equal((await env.get()).state, 'ready')
    }
    assert.equal(await readFile(join(env.board, 'watch.pid'), 'utf8'), pid)
    assert.equal(await exists(join(env.board, 'watch.stopped')), false)
    assert.equal(await exists(join(own.path, 'watch.pid')), false)
  } finally { await rm(link, { force: true }); await own.close() }
})

test('a board that has not loaded is retried when focus moves to another workspace without a board of its own', async () => {
  const env = await sharedWorker({}, [], 'error')
  const own = await ownBoard(env)
  try {
    await until(async () => (await env.get()).state === 'cli-error')
    await writeFile(join(env.board, 'mode'), 'shared')
    await own.focus('main-first')
    await env.ready()
    assert.equal((await env.get()).workspaceId, env.board)
  } finally { await own.close() }
})

test('a confirmation from one board is refused after switching to the other', async () => {
  const env = await sharedWorker()
  const own = await ownBoard(env)
  try {
    await env.ready()
    const shared = await env.worker.request('tasks.prepare', env.input) as Preview
    await own.focus('own')
    await until(shows(env, 'own'))
    await assert.rejects(env.worker.request('tasks.confirm', { token: shared.token }), /expired/)
    await assert.rejects(env.worker.request('tasks.prepare', env.input), /no longer/)
    const mine = await env.worker.request('tasks.prepare', { ...actionInput, workspaceId: 'own' }) as Preview
    await own.focus('main-first')
    await until(async () => (await env.get()).workspaceId === env.board && (await env.get()).state === 'ready')
    await assert.rejects(env.worker.request('tasks.confirm', { token: mine.token }), /expired/)
    assert.deepEqual(env.created(), [])
  } finally { await own.close() }
})

test('with an invalid boardPath a workspace with its own board still works and the others show the reason', async () => {
  const env = await sharedWorker({ boardPath: 'relative/board' })
  const own = await ownBoard(env)
  try {
    await until(async () => (await env.get()).state === 'no-backlog')
    assert.match((await env.get()).message, /absolute path/)
    await own.focus('own')
    await until(shows(env, 'own'))
    await own.focus('code')
    await until(async () => (await env.get()).state === 'no-backlog')
    assert.match((await env.get()).message, /absolute path/)
    assert.equal((await env.get()).workspaceId, 'relative/board')
  } finally { await own.close() }
})

test('an own board needs a local workspace: a workspace without backlog/config.yml shows the shared board', async () => {
  const env = await sharedWorker()
  const own = await ownBoard(env)
  try {
    await env.ready()
    await rm(join(own.path, 'backlog/config.yml'))
    await own.focus('own')
    assert.equal((await env.get()).workspaceId, env.board)
    env.host.respond('workspace.list', () => { throw hostError('action_failed', 'Orca is busy.') })
    await own.focus('code')
    assert.equal((await env.get()).workspaceId, env.board)
    assert.equal((await env.get()).state, 'ready')
  } finally { await own.close() }
})

test('a workspace that records no host counts as local for its own board', async () => {
  const env = await sharedWorker()
  const own = await ownBoard(env, { hostId: null })
  try {
    await env.ready()
    await own.focus('own')
    await until(shows(env, 'own'))
  } finally { await own.close() }
})

test('with no shared board a focus change refuses a confirmation at once, even while the queue is busy', async () => {
  const env = await actionWorker()
  try {
    const preview = await env.worker.request('tasks.prepare', actionInput) as Preview
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    env.host.respond('settings.get', async () => { await gate; return { settings: { agents: 'codex,claude' } } })
    await env.api.settings.set('counterStatus', 'Done')
    await delay(20)
    env.host.respond('workspace.readContext', context('two'))
    const moving = env.worker.emit('workspace.changed', { context: context('two') })
    await assert.rejects(env.worker.request('tasks.confirm', { token: preview.token }), /expired/)
    release()
    await moving
    assert.equal(env.host.callsOf('workspace.create').length, 0)
  } finally { await env.close() }
})

test('with no shared board rapid focus changes make one loading pass', async () => {
  const env = await actionWorker()
  try {
    const loading = () => snapshotsOf(env.worker).filter(item => item.state === 'loading').length
    const before = loading()
    const moves = ['two', 'one', 'two', 'one'].map(id => env.worker.emit('workspace.changed', { context: context(id) }))
    await Promise.all(moves)
    await until(async () => (await env.worker.request('tasks.get')).tasks[0]?.status === 'Done')
    assert.ok(loading() - before <= 1)
  } finally { await env.close() }
})

test('a newer focus event replaces older ones that are still being located', async () => {
  const env = await sharedWorker()
  const own = await ownBoard(env)
  try {
    await env.ready()
    const pid = await readFile(join(env.board, 'watch.pid'), 'utf8')
    const loading = () => snapshotsOf(env.worker).filter(item => item.state === 'loading').length
    const before = loading()
    env.host.respond('workspace.readContext', context('main-first'))
    await Promise.all(['own', 'main-first', 'own', 'main-first'].map(id => env.worker.emit('workspace.changed', { context: context(id) })))
    assert.equal((await env.get()).workspaceId, env.board)
    assert.equal((await env.get()).focusedProject, 'first-repo')
    assert.equal(loading(), before)
    assert.equal(await readFile(join(env.board, 'watch.pid'), 'utf8'), pid)
    assert.equal(await exists(join(env.board, 'watch.stopped')), false)
  } finally { await own.close() }
})

test('a refresh that is moving to another board is replaced by a newer focus on the shared board', async () => {
  const env = await sharedWorker()
  const own = await ownBoard(env)
  try {
    await env.ready()
    await own.focus('own')
    await until(shows(env, 'own'))
    env.host.respond('workspace.readContext', context('main-second'))
    const toBoard = env.worker.emit('workspace.changed', { context: context('main-first') })
    const away = env.worker.emit('workspace.changed', { context: context('own') })
    const back = env.worker.emit('workspace.changed', { context: context('main-second') })
    await Promise.all([toBoard, away, back])
    await until(async () => (await env.get()).workspaceId === env.board && (await env.get()).state === 'ready')
    assert.equal((await env.get()).focusedProject, 'second-repo')
  } finally { await own.close() }
})

test('an older readContext answer never overwrites a newer focus event', async () => {
  const env = await sharedWorker({}, ['first-repo', 'second-repo'])
  try {
    await env.ready()
    // The first answer is slow and already out of date when it arrives.
    let asked = 0
    env.host.respond('workspace.readContext', async () => {
      if (asked++ > 0) return context('main-first')
      await delay(150)
      return context('code')
    })
    await env.api.settings.set('backlogPath', fixture)
    await delay(40)
    await env.worker.emit('workspace.changed', { context: context('main-first') })
    await until(async () => (await env.get()).focusedProject === 'first-repo')
    await delay(300)
    await env.ready()
    assert.equal((await env.get()).focusedProject, 'first-repo')
  } finally { await env.close() }
})

test('a confirmation is refused as soon as focus moves to a workspace that shows another board, but not to one that shows the same', async () => {
  const env = await sharedWorker()
  const own = await ownBoard(env)
  try {
    await env.ready()
    const reviewed = await env.worker.request('tasks.prepare', env.input) as Preview
    // The move has not finished: Orca is still answering the workspace list for it.
    let release!: () => void
    let gate: Promise<void> | undefined = new Promise<void>(resolve => { release = resolve })
    env.host.respond('workspace.list', async () => {
      const wait = gate
      gate = undefined
      await wait
      return { workspaces: env.workspaces, truncated: false }
    })
    env.host.respond('workspace.readContext', context('own'))
    const moving = env.worker.emit('workspace.changed', { context: context('own') })
    await assert.rejects(env.worker.request('tasks.confirm', { token: reviewed.token }), /expired|changed/)
    release()
    await moving
    assert.deepEqual(env.created(), [])
    await until(shows(env, 'own'))
    await own.focus('main-first')
    await until(async () => (await env.get()).workspaceId === env.board && (await env.get()).state === 'ready')
    const next = await env.worker.request('tasks.prepare', env.input) as Preview
    const sibling = env.worker.emit('workspace.changed', { context: context('main-second') })
    env.host.respond('workspace.readContext', context('main-second'))
    await env.worker.request('tasks.confirm', { token: next.token })
    await sibling
    assert.equal(env.created().length, 1)
  } finally { await own.close() }
})

test('a slow or silent project list does not delay the tickets or a switch to an own board', async () => {
  const env = await sharedWorker()
  const own = await ownBoard(env)
  try {
    await env.ready()
    env.host.respond('project.list', async () => { await delay(2500); return { projects: env.projects, truncated: false } })
    await writeFile(join(env.board, 'title'), 'Changed')
    await until(async () => (await env.get()).tasks[0]?.title === 'Changed')
    void env.worker.emit('workspace.changed', { context: context('own') })
    env.host.respond('workspace.readContext', context('own'))
    await until(shows(env, 'own'))
  } finally { await own.close() }
})

test('archived tickets do not name a project', async () => {
  const env = await sharedWorker({}, ['first-repo'])
  try {
    await env.ready()
    assert.deepEqual((await env.get()).projects, ['first-repo'])
    await writeFile(join(env.board, 'archived'), 'yes')
    await until(async () => (await env.get()).tasks[0]?.archived === true)
    assert.deepEqual((await env.get()).projects, [])
  } finally { await env.close() }
})

test('a shared board sends its own config and milestones with the projects, and an own board replaces them', async () => {
  const env = await sharedWorker()
  const own = await ownBoard(env)
  const milestone = join(env.board, 'backlog/milestones/m-0 - first.md')
  const titled = (title: string) => async () => (await env.get()).board?.milestones[0]?.title === title
  try {
    await env.ready()
    await mkdir(join(env.board, 'backlog/milestones'))
    await writeFile(milestone, '---\nid: m-0\ntitle: "First"\n---\n')
    await until(titled('First'))
    assert.deepEqual((await env.get()).projects, ['first-repo'])
    await own.focus('own')
    await until(shows(env, 'own'))
    await until(async () => (await env.get()).board?.milestones.length === 0)
    // The shared board is no longer watched.
    await writeFile(milestone, '---\nid: m-0\ntitle: "Later"\n---\n')
    await delay(400)
    assert.deepEqual((await env.get()).board?.milestones, [])
    await own.focus('main-first')
    await until(titled('Later'))
  } finally { await own.close() }
})

test('a milestone edit while an action is prepared does not refuse it', async () => {
  const env = await sharedWorker()
  let release: (() => void) | undefined
  try {
    await env.ready()
    await until(async () => (await env.get()).board !== undefined)
    const gate = new Promise<void>(resolve => { release = resolve })
    env.host.respond('workspace.list', async () => { await gate; return { workspaces: env.workspaces, truncated: false } })
    const preparing = env.worker.request('tasks.prepare', env.input) as Promise<Preview>
    await mkdir(join(env.board, 'backlog/milestones'))
    await writeFile(join(env.board, 'backlog/milestones/m-0 - first.md'), '---\nid: m-0\ntitle: "First"\n---\n')
    // Panel requests are answered one at a time, so read the posts while prepare waits.
    await until(async () => snapshotsOf(env.worker).at(-1)?.board?.milestones.length === 1)
    release!()
    assert.equal((await preparing).kind, 'preview')
  } finally { release?.(); await env.close() }
})

test('a confirmation is refused when focus moves to another board during its last look at the focus', async () => {
  const env = await sharedWorker()
  const own = await ownBoard(env)
  try {
    await env.ready()
    const reviewed = await env.worker.request('tasks.prepare', env.input) as Preview
    let moving: Promise<unknown> | undefined
    let calls = 0
    env.host.respond('workspace.list', async () => {
      // The first call belongs to preparing again, the second to the last look.
      if (++calls === 2) {
        env.host.respond('workspace.readContext', context('own'))
        moving = env.worker.emit('workspace.changed', { context: context('own') })
        await delay(20)
      } else if (calls > 2) await delay(200)
      return { workspaces: env.workspaces, truncated: false }
    })
    await assert.rejects(env.worker.request('tasks.confirm', { token: reviewed.token }), /changed/)
    assert.ok(moving)
    await moving
    assert.deepEqual(env.created(), [])
  } finally { await own.close() }
})

test('a boardPath change while a focus is being located keeps the new board', async () => {
  const env = await sharedWorker()
  const other = await workspace('shared')
  let release: (() => void) | undefined
  try {
    await mkdir(join(other, 'backlog/tasks'))
    await writeFile(join(other, 'labels.json'), JSON.stringify(['first-repo']))
    await env.ready()
    const gate = new Promise<void>(resolve => { release = resolve })
    let calls = 0
    env.host.respond('workspace.list', async () => {
      if (++calls === 1) await gate
      return { workspaces: env.workspaces, truncated: false }
    })
    env.host.respond('workspace.readContext', context('main-first'))
    const moving = env.worker.emit('workspace.changed', { context: context('main-first') })
    await env.api.settings.set('boardPath', other)
    // The kit answers requests only after the pending focus event, so read the posts meanwhile.
    await until(async () => { const last = snapshotsOf(env.worker).at(-1); return last?.workspaceId === other && last.state === 'ready' })
    release!()
    await moving
    await writeFile(join(other, 'title'), 'Changed')
    await until(async () => (await env.get()).tasks[0]?.title === 'Changed')
    assert.equal((await env.get()).workspaceId, other)
    const preview = await env.worker.request('tasks.prepare', { ...env.input, workspaceId: other }) as Preview
    assert.equal(preview.kind, 'preview')
  } finally {
    release?.()
    await env.close()
    await rm(other, { recursive: true, force: true })
  }
})
