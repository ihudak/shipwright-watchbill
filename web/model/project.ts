// The sessions under their projects, in the order of the wall's projects.
import type { Wall, WallSession } from '../../server/wall.ts'
import { inOrder } from './place.ts'
import { byTime } from './time.ts'

export type Group = { id?: string; name: string; servers?: string[]; sessions: WallSession[] }

export const NO_PROJECT = 'No project'

// One without an identity in its repository, as contract/report.ts has it. That file would bring the
// whole check of a report into the pages.
export const isPrivate = (id: string): boolean => id.startsWith('addr:')

const names = new Intl.Collator('en', { sensitivity: 'base' })

// The sessions of one repository side by side, by its name, and those without one last. Among the
// sessions of one repository the order stays.
const byRepo = (sessions: WallSession[]): WallSession[] => sessions.toSorted((a, b) =>
  Number(a.repo === undefined) - Number(b.repo === undefined) || names.compare(a.repo ?? '', b.repo ?? ''))

const grouped = (wall: Wall, sessions: WallSession[]): Group[] => wall.projects
  .map(p => ({ ...p, sessions: byRepo(sessions.filter(s => s.project === p.id)) })).filter(p => p.sessions.length)

// One's own sessions, those without a project last, and in each by repository.
export function ownProjects(wall: Wall): Group[] {
  const own = inOrder(wall.machines, wall.sessions)
  const free = own.filter(s => s.project === undefined)
  return [...grouped(wall, own), ...free.length ? [{ name: NO_PROJECT, sessions: byRepo(free) }] : []]
}

// Everybody's sessions that belong to a project, by repository. In one repository: one's own first, then
// person by person.
export function teamProjects(wall: Wall): Group[] {
  const others = wall.sessions.filter(s => !s.mine).sort((a, b) => names.compare(a.person.name, b.person.name)
    || a.person.id.localeCompare(b.person.id) || byTime(a.startedAt, b.startedAt) || a.id.localeCompare(b.id))
  return grouped(wall, [...inOrder(wall.machines, wall.sessions), ...others])
}
