// The sessions under their projects, in the order of the wall's projects.
import type { Wall, WallSession } from '../../server/wall.ts'
import { inOrder } from './place.ts'
import { byTime } from './time.ts'

export type Group = { id?: string; name: string; servers?: string[]; sessions: WallSession[] }

export const NO_PROJECT = 'No project'

// The repository of a session as the viewer is told it: of one's own, where the changes are made now;
// of another's, and where that is not known, the one that everybody who sees the session reads.
export const repoOf = (s: WallSession): string | undefined => s.details?.repo ?? s.repo

// One without an identity in its repository, as contract/report.ts has it. That file would bring the
// whole check of a report into the pages.
export const isPrivate = (id: string): boolean => id.startsWith('addr:')

const names = new Intl.Collator('en', { sensitivity: 'base' })

const grouped = (wall: Wall, sessions: WallSession[]): Group[] => wall.projects
  .map(p => ({ ...p, sessions: sessions.filter(s => s.project === p.id) })).filter(p => p.sessions.length)

// One's own sessions, those without a project last.
export function ownProjects(wall: Wall): Group[] {
  const own = inOrder(wall.machines, wall.sessions)
  const free = own.filter(s => s.project === undefined)
  return [...grouped(wall, own), ...free.length ? [{ name: NO_PROJECT, sessions: free }] : []]
}

// Everybody's sessions that belong to a project: one's own first, then person by person.
export function teamProjects(wall: Wall): Group[] {
  const others = wall.sessions.filter(s => !s.mine).sort((a, b) => names.compare(a.person.name, b.person.name)
    || a.person.id.localeCompare(b.person.id) || byTime(a.startedAt, b.startedAt) || a.id.localeCompare(b.id))
  return grouped(wall, [...inOrder(wall.machines, wall.sessions), ...others])
}
