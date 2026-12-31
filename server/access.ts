// Who sees what. Every page and every answer goes by these rules, and no other place decides it.
import { isPrivate } from '../contract/report.ts'
import type { Db } from './db.ts'

// The projects that the viewer sees: as an admin all, else those in which they are a member.
const SEEN = `FROM project p WHERE (EXISTS (SELECT 1 FROM person WHERE id = :viewer AND admin = 1)
  OR EXISTS (SELECT 1 FROM member m WHERE m.project = p.id AND m.person = :viewer AND m.status = 'member'))`

// The ids of the projects in which the viewer sees more than their own sessions. A private project,
// 'addr:...', is never among them: two people can have the same id for it.
export function visibleProjects(db: Db, viewer: string): Set<string> {
  return new Set(db.prepare(`SELECT p.id ${SEEN}`).all({ viewer }).map(row => row.id as string))
}

// What the viewer sees of a session: all of it, which is for its owner alone; what a team gets to
// know of it; or nothing, not even that it is there.
export function maySee(
  db: Db, viewer: string, { person, project }: { person: string; project: string | null },
): 'all' | 'work' | 'none' {
  if (person === viewer) return 'all'
  if (project === null || isPrivate(project)) return 'none'
  // An owner who waits or was removed shows their sessions to nobody, an admin included.
  const seen = db.prepare(`SELECT 1 ${SEEN} AND p.id = :project AND EXISTS
    (SELECT 1 FROM member o WHERE o.project = p.id AND o.person = :person AND o.status = 'member')`)
    .get({ viewer, project, person })
  return seen ? 'work' : 'none'
}
