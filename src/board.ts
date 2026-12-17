import { watch, type FSWatcher } from 'node:fs'
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { DEFAULT_PRIORITIES, DEFAULT_TYPES } from './filters'
import type { BacklogTask } from './protocol'

export type BoardData = {
  statuses: string[]
  priorities: string[]
  types: string[]
  milestones: { id: string; title: string }[]
}

// Supported YAML subset: a top-level key with a single-line flow sequence or
// an indented block sequence, using plain, single-quoted or JSON-compatible double-quoted
// strings. YAML aliases, anchors, multiline flow sequences and block scalars are unsupported.
// Parse scalars explicitly so commas and quotes inside names stay intact.
export function yamlScalar(text: string): string {
  const value = text.trim()
  const quoted = value.startsWith('"') ? value.match(/^"(?:\\.|[^"\\])*"/) : value.startsWith("'") ? value.match(/^'(?:''|[^'])*'/) : undefined
  if (quoted === undefined) return value.replace(/\s+#.*$/, '').trim()
  // Only a comment may follow the closing quote.
  if (!quoted || !/^\s*(#.*)?$/.test(value.slice(quoted[0].length))) throw new Error('Invalid quoted value.')
  return value.startsWith('"') ? JSON.parse(quoted[0]) : quoted[0].slice(1, -1).replace(/''/g, "'")
}

// Returns undefined when the key is absent and throws when its list is malformed.
export function configList(config: string, key: string): string[] | undefined {
  const lines = config.split(/\r?\n/)
  const index = lines.findIndex(line => new RegExp(`^${key}\\s*:`).test(line))
  if (index < 0) return undefined
  const tail = lines[index].replace(new RegExp(`^${key}\\s*:\\s*`), '')
  let result: string[]
  if (tail.startsWith('[')) {
    const items = tail.match(/"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^,\[\]]+/g) || []
    result = items.filter(item => !item.trim().startsWith('#')).map(yamlScalar)
  } else {
    result = []
    for (const line of lines.slice(index + 1)) {
      if (/^\S/.test(line) && !line.startsWith('#')) break
      const match = line.match(/^\s+-\s+(.*)$/)
      if (match) result.push(yamlScalar(match[1]))
    }
  }
  if (result.some(item => !item)) throw new Error(`Invalid Backlog ${key}.`)
  return result
}

// Prefer configured statuses supplied by the CLI; this parser is only the config fallback.
export function configStatuses(config: string): string[] {
  const result = configList(config, 'statuses')
  if (!result) throw new Error('Backlog config has no statuses.')
  if (!result.length) throw new Error('Invalid Backlog statuses.')
  return result
}

const MAX_MILESTONE_BYTES = 64 * 1024
const inside = (root: string, path: string) => {
  const remainder = relative(root, path)
  return remainder !== '' && remainder !== '..' && !remainder.startsWith(`..${sep}`) && !isAbsolute(remainder)
}

async function readMilestones(folder: string): Promise<BoardData['milestones']> {
  let root: string
  let names: string[]
  try {
    root = await realpath(join(folder, 'milestones'))
    // A milestones folder that is a link to somewhere outside the board is not read.
    if (!inside(await realpath(folder), root)) return []
    names = (await readdir(root)).filter(name => name.toLowerCase().endsWith('.md')).sort()
  } catch { return [] }
  const found = new Map<string, string>()
  for (const name of names) {
    try {
      const path = await realpath(join(root, name))
      const info = await stat(path)
      if (!inside(root, path) || !info.isFile() || info.size > MAX_MILESTONE_BYTES) continue
      const lines = (await readFile(path, 'utf8')).split(/\r?\n/)
      if (lines[0]?.trim() !== '---') continue
      const end = lines.indexOf('---', 1)
      const front = lines.slice(1, end < 0 ? undefined : end)
      const field = (key: string) => {
        const line = front.find(item => item.startsWith(`${key}:`))
        return line ? yamlScalar(line.slice(key.length + 1)) : ''
      }
      const id = field('id')
      if (id && !found.has(id)) found.set(id, field('title') || id)
    } catch { /* A file that cannot be read or parsed only loses its title. */ }
  }
  return [...found].map(([id, title]) => ({ id, title }))
}

// Throws when config.yml is unreadable or malformed, so a half-edited file is never published.
export async function readBoard(folder: string): Promise<BoardData> {
  const config = await readFile(join(folder, 'config.yml'), 'utf8')
  const list = (key: string, fallback: string[]) => { const value = configList(config, key); return value?.length ? value : fallback }
  return {
    statuses: configList(config, 'statuses') ?? [],
    priorities: list('priorities', DEFAULT_PRIORITIES),
    types: list('types', DEFAULT_TYPES),
    milestones: await readMilestones(folder)
  }
}

// Watches the folders, not the files: editors replace files, and `milestones` may appear later.
// Publishes only when the data changed. Returns a function that stops everything.
export function watchBoard(folder: string, onChange: (board: BoardData) => void, delayMs = 150): () => void {
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let last: string | undefined
  let latest = 0
  let milestones: FSWatcher | undefined
  const reread = async () => {
    const run = ++latest
    try {
      const board = await readBoard(folder)
      const key = JSON.stringify(board)
      if (closed || run !== latest || key === last) return
      last = key
      onChange(board)
    } catch { /* Keep the last good data while the config is unreadable. */ }
  }
  const schedule = () => {
    if (closed) return
    clearTimeout(timer)
    timer = setTimeout(() => { armMilestones(); void reread() }, delayMs)
  }
  const watchFolder = (path: string, filter: (name: string | null) => boolean, onRename?: (name: string | null) => void): FSWatcher | undefined => {
    try {
      const watcher = watch(path, (event, name) => {
        const file = name === null ? null : String(name)
        if (event === 'rename') onRename?.(file)
        if (filter(file)) schedule()
      })
      watcher.on('error', () => { watcher.close(); if (milestones === watcher) milestones = undefined; schedule() })
      return watcher
    } catch { return undefined }
  }
  const armMilestones = () => {
    if (closed || milestones) return
    milestones = watchFolder(join(folder, 'milestones'), () => true)
  }
  const board = watchFolder(folder, name => name === null || name === 'config.yml' || name === 'milestones', name => {
    // A replaced folder leaves the old watcher pointing at nothing.
    if (name === 'milestones') { milestones?.close(); milestones = undefined }
  })
  armMilestones()
  void reread()
  return () => {
    closed = true
    clearTimeout(timer)
    milestones?.close()
    board?.close()
  }
}

const text = (value: unknown) => typeof value === 'string' && value ? value : undefined

// Optional fields come from the CLI and may be missing or of another type: keep what is valid.
export function cleanTask(task: BacklogTask): BacklogTask {
  const { milestone, priority, type, assignees, isReady, ...rest } = task as BacklogTask & Record<string, unknown>
  return {
    ...rest,
    ...(milestone === null || text(milestone) ? { milestone: milestone as string | null } : {}),
    ...(priority === null || text(priority) ? { priority: priority as string | null } : {}),
    ...(text(type) ? { type: type as string } : {}),
    ...(Array.isArray(assignees) ? { assignees: assignees.filter((item): item is string => typeof item === 'string') } : {}),
    ...(typeof isReady === 'boolean' ? { isReady } : {})
  } as BacklogTask
}
