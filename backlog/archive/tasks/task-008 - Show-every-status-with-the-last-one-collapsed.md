---
id: TASK-008
title: Show every status, with the last one collapsed
status: To Do
assignee: []
created_date: '2026-12-17T17:38:04Z'
updated_date: '2026-12-17T17:53:50Z'
labels:
  - panel
  - tests
  - docs
dependencies: []
documentation:
  - backlog/docs/doc-001 - Design-—-Backlog.md-panel-for-Orca.md
priority: high
ordinal: 8000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The panel hides the last status unless showDone is on, so a board with four statuses looks as if it had three and finished work seems lost. Independent of the shared board, so it can be offered upstream alone.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Every configured status has a section with its ticket count, in configured order
- [ ] #2 The last status starts collapsed; with showDone on it starts open
- [ ] #3 Search finds tickets in the last status
<!-- AC:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Dropped by the user: the last status does not need a section, showDone already covers it.
<!-- SECTION:NOTES:END -->
