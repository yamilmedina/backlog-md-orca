#!/usr/bin/env node
// Prints one task list whose optional fields are valid on one task and of the wrong type on another.
const tasks = [
  { id: 'TASK-001', title: 'Good', status: 'To Do', labels: [], milestone: 'm-0', priority: 'high', type: 'bug', assignees: ['ana'], isReady: true },
  { id: 'TASK-002', title: 'Bad', status: 'To Do', labels: [], milestone: 7, priority: { x: 1 }, type: [], assignees: 'ana', isReady: 'yes' }
]
process.stdout.write(JSON.stringify({ schemaVersion: 1, kind: 'task-list', tasks }))
setInterval(() => {}, 1000)
