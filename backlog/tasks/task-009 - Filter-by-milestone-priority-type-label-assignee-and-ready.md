---
id: TASK-009
title: Filter by milestone, priority, type, label, assignee and ready
status: In Review
assignee: []
created_date: '2026-12-17T17:38:04Z'
updated_date: '2026-12-17T22:29:42Z'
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
- [x] #1 A collapsible Filters section offers a filter only for fields that tickets on the board use, plus ready only
- [x] #2 Milestones show their titles; priorities and types follow the order and spelling of the board config
- [x] #3 Filters combine with each other and with search, can be cleared at once, and are remembered for the same board only
- [x] #4 Editing the board config or a milestone updates statuses, filters and titles without a ticket change
- [x] #5 A remembered value that no longer exists does not hide tickets
<!-- AC:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Evidence: merged at 0d1c5c0; 137/137 tests on five runs; typecheck, plugin validate and check pass; independent Opus review PASS at a4421aa. Live in Orca on the plugin's own board (Filters section shown). Next: user acceptance; offer branch yamilmedina/board-filters (867b669) upstream on its own, only with the user's OK.
<!-- SECTION:NOTES:END -->
