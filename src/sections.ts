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
