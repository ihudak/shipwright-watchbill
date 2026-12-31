// Who sees what. Every page and every answer goes by these rules, and no other place decides it. Who
// is in a project is worked out by the view membership of the database.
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
