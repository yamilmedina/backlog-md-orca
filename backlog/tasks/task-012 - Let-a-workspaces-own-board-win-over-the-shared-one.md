---
id: TASK-012
title: Let a workspace's own board win over the shared one
status: In Progress
assignee: []
created_date: '2026-12-17T17:38:04Z'
updated_date: '2026-12-17T17:38:05Z'
labels:
  - worker
  - tests
  - docs
dependencies:
  - TASK-011
documentation:
  - backlog/docs/doc-001 - Design-—-Backlog.md-panel-for-Orca.md
priority: medium
ordinal: 12000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
With boardPath set, a repository that has its own Backlog.md board cannot show it.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 A local workspace with its own board shows it, and Start and Dispatch target that workspace project as without a shared board
- [ ] #2 Every other workspace shows the shared board
- [ ] #3 Focusing the workspace of the shared board keeps the shared behavior and watcher
- [ ] #4 A confirmation prepared on one board cannot be used after switching to the other
<!-- AC:END -->
