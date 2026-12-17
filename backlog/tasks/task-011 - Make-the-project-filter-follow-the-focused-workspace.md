---
id: TASK-011
title: Make the project filter follow the focused workspace
status: In Review
assignee: []
created_date: '2026-12-17T17:38:04Z'
updated_date: '2026-12-17T22:29:42Z'
labels:
  - worker
  - panel
  - tests
  - docs
dependencies:
  - TASK-010
documentation:
  - backlog/docs/doc-001 - Design-—-Backlog.md-panel-for-Orca.md
priority: high
ordinal: 11000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
With a shared board the list shows every repository, so the filter has to be changed by hand on each workspace switch.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Current workspace is the default project filter and changes with the focused project, worktrees included
- [x] #2 A ticket with the labels of two projects shows in both
- [x] #3 In a workspace whose project has no tickets, every ticket shows
- [x] #4 Choosing a project keeps it across workspace switches until Current workspace is chosen again
- [x] #5 Switching between workspaces that show the shared board does not restart the watcher
<!-- AC:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Evidence: merged at 0d1c5c0; 137/137 tests on five runs; typecheck, plugin validate and check pass; independent Opus review PASS at a4421aa. Next: user acceptance after switching between code workspaces with the panel open.
<!-- SECTION:NOTES:END -->
