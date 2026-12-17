---
id: TASK-007
title: Read one shared board from every workspace
status: In Review
assignee:
  - '@yamilmedina'
created_date: '2026-12-17T16:39:35Z'
updated_date: '2026-12-17T17:29:12Z'
labels:
  - worker
  - actions
  - tests
  - docs
dependencies: []
documentation:
  - backlog/docs/doc-001 - Design-—-Backlog.md-panel-for-Orca.md
priority: high
ordinal: 7000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Some people keep one Backlog.md board in its own folder with tickets for several code repositories. The plugin reads only the focused workspace, so the panel is empty in every code workspace, and Start and Dispatch create a worktree of the board repository instead of the repository the ticket is about.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 With boardPath set, the panel, search and counter show that board from any focused workspace, and focus changes do not restart the watcher
- [x] #2 With boardPath set, Open task opens the file in the Orca workspace of the board, or says the board is not in Orca
- [x] #3 With boardPath set, Start and Dispatch target the project labelProjects maps the ticket to, and the confirmation names that project
- [x] #4 An unmapped ticket, an invalid mapping, or a missing, ambiguous, remote or folder project is refused with a clear message and creates nothing
- [x] #5 A dispatched prompt tells the agent which folder holds the board
- [ ] #6 With boardPath empty, behavior is unchanged and the existing tests pass with no changed assertions
- [x] #7 Capabilities are unchanged and the README covers the new settings and limitations
- [x] #8 With a shared board, Open task also shows the board workspace, so the opened file is visible
- [x] #9 A confirmation, refusal or result appears on the ticket whose button was pressed, not only at the top of a long list
- [x] #10 With labelProjects set, the panel filters tickets by project, including tickets without one, and remembers the choice
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Settings (both strings, default empty)
- boardPath: absolute path, or one starting with ~/. Empty means the focused workspace, as today.
- labelProjects: "label=project, label=project". The first entry that matches a ticket label wins. Labels ignore case; project names are exact. Ignored while boardPath is empty, so current users see no change.

Design
1. The snapshot source id is the boardPath value when it is set, else the focused workspace id. Panel requests already echo that id, so the panel needs no change and a request from an older source is still refused.
2. Refresh reads the board folder and skips workspace.readContext. workspace.changed does not restart a working watcher. After a failure, a real focus change retries, as it does today.
3. Open: find the local workspace whose real path is the board, then editor.open there. taskPath containment runs against the board root.
4. Start and Dispatch: one target project, from the focused workspace or from labelProjects and project.list. The rest of the code is shared, so startCommand runs in the main workspace of the mapped project. The target does not depend on focus, so a focus change does not cancel a confirmation.
5. Confirmation shows the project name and path, because projectId alone does not let a person spot a wrong repository.
6. Dispatch appends one fixed line with the board folder, and {path} becomes absolute. No {board} placeholder: it would only help people who edit the prompt, while the fixed line works with any prompt.

Failures (nothing is created or opened)
- boardPath relative, or without backlog/config.yml: no-backlog state with the reason. No fallback to the focused workspace.
- Board not a local Orca workspace: Open explains it. Browsing, Start and Dispatch still work.
- labelProjects entry without label=project: refused. Skipping it could pick a later entry and the wrong repository.
- No matching label, including an empty labelProjects: refused, names the ticket and the setting.
- Project missing, on another host, duplicated, a plain folder, or project list truncated: refused with the reason.

Alternative rejected: no mapping, use the label that equals a project name. A ticket can carry two labels that are both projects, so an explicit order is needed.

Tests (first, with fixtures only): source and watcher under focus changes, retry after failure, settings switch on and off, boardPath errors and ~/, open in board workspace and symlink escape, mapping order and every refusal, startCommand target, prompt, stale confirmations, hostile titles and labels, mapping ignored when boardPath is empty.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented. typecheck, validate, check and 68/68 tests pass; capabilities equal main. Next: independent review.

Independent review: first pass PASS with one low bug (board stuck in loading was not retried) and three nits; fixes re-checked by a fresh reviewer, PASS. 69/69 tests. Run on a real 44-ticket board with a mocked host: 36 tickets map, 8 unmapped are refused. Not run inside Orca yet. Criterion 6 is left unchecked for the reviewer: behavior is unchanged, but one existing test's expected settings object gained the two new keys.

Live use found: Open left the file in a hidden workspace, and confirmations were off screen in a long list. Requested: filter by project. Next: fix all three.

Fixed all three and checked Open and the Project filter control in Orca. Independent review PASS; its low findings on lost confirmations, repeated ids and filtering mid-action are fixed with tests (74/74), not reviewed again. Next: confirm criterion 9 by pressing Start in Orca, and decide criterion 6.
<!-- SECTION:NOTES:END -->

## Comments

<!-- COMMENTS:BEGIN -->
author: @yamilmedina
created: 2026-12-17T17:29:12Z

---

The user tried the fixes in Orca and confirmed they work.

---
<!-- COMMENTS:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
boardPath makes the panel, search, counter and actions use one shared board from any workspace. labelProjects picks the project for Start and Dispatch, and anything unclear is refused without creating a workspace. Capabilities are unchanged. Behavior with boardPath empty is unchanged.
<!-- SECTION:FINAL_SUMMARY:END -->
