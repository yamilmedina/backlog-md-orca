#!/usr/bin/env node
// Deliberately pretty-printed and concatenated without a newline boundary.
const fs = require('node:fs')
const mode = fs.readFileSync('mode', 'utf8').trim()
fs.writeFileSync('watch.pid', String(process.pid))
fs.writeFileSync('watch.args.json', JSON.stringify(process.argv.slice(2)))
process.on('SIGTERM', () => {
  fs.writeFileSync('watch.stopped', 'yes')
  process.exit(0)
})
if (process.argv.slice(2).join(' ') !== 'task list --json --watch') process.exit(9)
if (mode === 'error') {
  process.stderr.write('fixture failure')
  process.exit(2)
}
const task = { id: 'TASK-007', title: 'Quotes " and braces } { and a newline\ninside', status: 'To Do', labels: [] }
if (mode === 'actions') { task.title = 'Untrusted ; & | `cmd`\n{agent} {id} $(touch /tmp/never)'; task.labels = ['$(bad) {agent} ; \n']; }
const response = { schemaVersion: mode === 'schema' ? 2 : 1, kind: 'task-list', tasks: [task] }
if (mode === 'counter') response.tasks = [1, 2, 3].map(n => ({ ...task, id: `TASK-00${n}`, status: 'In Review' }))
if (mode === 'statuses') response.statuses = ['Custom', 'Finished']
const quiet = mode === 'shared' || mode === 'silent'
const first = quiet ? '' : JSON.stringify(response, null, 2)
process.stdout.write(first.slice(0, 35))
setTimeout(() => {
  process.stdout.write(first.slice(35))
  if (mode !== 'schema' && !quiet) process.stdout.write(JSON.stringify({ ...response, tasks: mode === 'counter' ? response.tasks.slice(0, 1) : [{ ...task, status: 'Done' }] }, null, 2))
}, 20)
setInterval(() => {}, 1000)
// Shared-board tests edit labels.json and title; emit a new list whenever either changes, as the real CLI does.
let last = ''
if (mode === 'shared') setInterval(() => {
  const labels = JSON.parse(fs.readFileSync('labels.json', 'utf8') || '[]')
  const title = fs.existsSync('title') ? fs.readFileSync('title', 'utf8') : 'Example'
  const archived = fs.existsSync('archived')
  const next = JSON.stringify({ ...response, tasks: [{ ...task, title, labels, archived }] })
  if (next !== last) process.stdout.write(last = next)
}, 10)
