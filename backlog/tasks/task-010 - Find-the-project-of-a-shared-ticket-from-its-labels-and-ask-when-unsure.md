---
id: TASK-010
title: Find the project of a shared ticket from its labels and ask when unsure
status: In Review
assignee: []
created_date: '2026-12-17T17:38:04Z'
updated_date: '2026-12-17T22:29:42Z'
labels:
  - worker
  - panel
  - actions
  - tests
  - docs
dependencies:
  - TASK-007
documentation:
  - backlog/docs/doc-001 - Design-—-Backlog.md-panel-for-Orca.md
priority: high
ordinal: 10000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
labelProjects makes every user repeat names that already match: ticket labels usually equal the Orca project name. A fixed order for tickets with two project labels is a guess. The setting was never released, so it can be removed.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A ticket with one label that names a local Git project in Orca goes to that project, ignoring case
- [x] #2 A ticket whose labels name several projects, or none, asks which project to use and creates nothing until one is chosen and confirmed
- [x] #3 Projects with the same name can be told apart by path when choosing
- [x] #4 Only a project the worker offered is accepted
- [x] #5 labelProjects is gone from the manifest, code and README
<!-- AC:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Evidence: merged at 0d1c5c0; 137/137 tests on five runs; typecheck, plugin validate and check pass; independent Opus review PASS at a4421aa. Next: user acceptance after trying Start or Dispatch on a shared-board ticket.
<!-- SECTION:NOTES:END -->
