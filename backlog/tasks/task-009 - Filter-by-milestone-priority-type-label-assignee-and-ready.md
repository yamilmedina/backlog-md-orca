---
id: TASK-009
title: Filter by milestone, priority, type, label, assignee and ready
status: In Progress
assignee: []
created_date: '2026-12-17T17:38:04Z'
updated_date: '2026-12-17T17:53:50Z'
labels:
  - panel
  - worker
  - tests
  - docs
dependencies: []
documentation:
  - backlog/docs/doc-001 - Design-—-Backlog.md-panel-for-Orca.md
priority: high
ordinal: 9000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Search is the only way to narrow a long list. The task list already carries milestone, priority, type, assignees and isReady, but milestones arrive as ids such as m-3, and the CLI watcher reports neither config edits nor new milestones. Independent of the shared board, so it can be offered upstream alone.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 A collapsible Filters section offers a filter only for fields that tickets on the board use, plus ready only
- [ ] #2 Milestones show their titles; priorities and types follow the order and spelling of the board config
- [ ] #3 Filters combine with each other and with search, can be cleared at once, and are remembered for the same board only
- [ ] #4 Editing the board config or a milestone updates statuses, filters and titles without a ticket change
- [ ] #5 A remembered value that no longer exists does not hide tickets
<!-- AC:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Filters cover only the statuses the panel shows. The last status stays hidden unless showDone is on, as before.
<!-- SECTION:NOTES:END -->
