// Who sees what, and who hears that it changed. Every page, answer and event goes by these rules, and
// no other place decides it. Who is in a project is worked out by the view membership of the database.
import type { Db } from './db.ts'

const ADMIN = 'EXISTS (SELECT 1 FROM person WHERE id = :viewer AND admin = 1)'

// Whether the viewer decides about projects, and is told who is in them and who waits.
export const mayManage = (db: Db, viewer: string): boolean =>
  db.prepare(`SELECT ${ADMIN} AS admin`).get({ viewer })!.admin === 1

// Whether the viewer sees a project: as an admin each one, else those in which they are a member.
const sees = (project: string) => `(${ADMIN} OR EXISTS
  (SELECT 1 FROM membership v WHERE v.project = ${project} AND v.person = :viewer AND v.status = 'member'))`

// The ids of the projects in which the viewer sees more than their own sessions. A private project,
// 'addr:...', is never among them: two people can have the same id for it.
export function visibleProjects(db: Db, viewer: string): Set<string> {
  return new Set(db.prepare(`SELECT p.id FROM project p WHERE ${sees('p.id')}`).all({ viewer }).map(row => row.id as string))
}

export type Sight = 'all' | 'work' | 'none'
type Owned = { person: string; project: string | null }

// What the viewer sees of each session: all of it, which is for its owner alone; what a team gets to
// know of it; or nothing, not even that it is there. However many there are, it is one question to
// the database.
export function maySeeEach(db: Db, viewer: string, sessions: Owned[]): Sight[] {
  // An owner who waits or was removed shows their sessions to nobody, an admin included. A session
  // without a project, or in a private one, has no membership.
  const work = sessions.every(s => s.person === viewer) ? [] : db.prepare(`SELECT s.key
    FROM json_each(:sessions) s JOIN membership m ON m.project = s.value ->> 0 AND m.person = s.value ->> 1
    WHERE m.status = 'member' AND ${sees('m.project')}`)
    .all({ viewer, sessions: JSON.stringify(sessions.map(s => [s.project, s.person])) })
  const isWork = new Set(work.map(row => row.key))
  return sessions.map((s, i) => s.person === viewer ? 'all' : isWork.has(i) ? 'work' : 'none')
}

export const maySee = (db: Db, viewer: string, session: Owned): Sight => maySeeEach(db, viewer, [session])[0]!

// An event says nothing, but that it comes at all tells that something happened. So it goes only to
// those whose wall can have changed.

export const adminsOf = (db: Db): string[] =>
  db.prepare('SELECT id FROM person WHERE admin = 1').all().map(row => row.id as string)

const membersOf = (db: Db, project: string): string[] =>
  db.prepare("SELECT person FROM membership WHERE project = ? AND status = 'member' ORDER BY person")
    .all(project).map(row => row.person as string)

// Who sees one of these sessions: its owner, and where the owner is in its project, the members and
// the admins.
export function whoSeesEach(db: Db, sessions: Owned[]): Set<string> {
  const told = new Set(sessions.map(s => s.person))
  for (const { person, project } of sessions) {
    const members = project === null ? [] : membersOf(db, project)
    if (members.includes(person)) for (const other of [...members, ...adminsOf(db)]) told.add(other)
  }
  return told
}

// For a change that touches projects: call this before the change, and what it returns after it. The
// members before and after and the admins hear. With by, the person whose report or profile changes,
// they hear only of a project in which that person is or was, or whose members are others now: what
// somebody who waits or was removed does is for their eyes alone. But where that person's own status
// changes, as when they start to wait, the admins hear: their page of projects shows it.
export function hearingOf(db: Db, projects: string[], by?: string): () => Set<string> {
  const status = (project: string) => by === undefined ? undefined
    : db.prepare('SELECT status FROM membership WHERE project = ? AND person = ?').get(project, by)?.status
  const before = [...new Set(projects)]
    .map(project => ({ project, was: membersOf(db, project), had: status(project) }))
  return () => {
    const told = new Set<string>()
    for (const { project, was, had } of before) {
      const is = membersOf(db, project)
      const concerned = by === undefined || was.includes(by) || is.includes(by) || was.join() !== is.join()
      if (concerned) for (const person of [...was, ...is]) told.add(person)
      if (concerned || status(project) !== had) for (const person of adminsOf(db)) told.add(person)
    }
    return told
  }
}

// Whoever has the project on their wall without being in it: by the name that they reported, or by a
// session of their own.
export const holdersOf = (db: Db, project: string): string[] =>
  db.prepare(`SELECT person FROM membership WHERE project = :project AND name IS NOT NULL
    UNION SELECT person FROM session WHERE project = :project`).all({ project }).map(row => row.person as string)

// For a change of a person: their name, their role, or that they are here at all. Called as hearingOf
// is. The person and the admins, whose page of people changes, hear, and who sees them.
export function hearingOfPerson(db: Db, person: string): () => Set<string> {
  const projects = db.prepare('SELECT project FROM member WHERE person = ?').all(person).map(row => row.project as string)
  const heard = hearingOf(db, projects, person)
  return () => new Set([person, ...adminsOf(db), ...heard()])
}
