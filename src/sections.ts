import { atom, read, set } from 'orca'
// Whether a status section is open. The last status starts closed unless showDone is on, but
// while a search or filter is active any section with matches opens. A click always wins.
export function sectionOpen(args: {
  index: number
  total: number
  showDone: boolean
  active: boolean
  matches: number
  chosen: boolean | undefined
}): boolean {
  if (args.chosen !== undefined) return args.chosen
  if (args.index < args.total - 1 || args.showDone) return true
  return args.active && args.matches > 0
}

// What the person did to the sections of one board. It resets when the board changes, because
// status names repeat across boards.
type SectionState = { workspaceId: string | null; open: Record<string, boolean>; extra: Record<string, number> }
const state = atom<SectionState>({ workspaceId: null, open: {}, extra: {} })
export const PAGE = 50

export function sectionState(workspaceId: string | null): SectionState {
  const value = read(state)
  return value.workspaceId === workspaceId ? value : { workspaceId, open: {}, extra: {} }
}
export function chooseSection(workspaceId: string | null, status: string, open: boolean): void {
  const value = sectionState(workspaceId)
  set(state, { ...value, open: { ...value.open, [status]: open } })
}
export function showMore(workspaceId: string | null, status: string): void {
  const value = sectionState(workspaceId)
  set(state, { ...value, extra: { ...value.extra, [status]: (value.extra[status] ?? 0) + PAGE } })
}
