// Who belongs to a project, and what the admins decide about it. Who sees what is in access.ts.
import { type CheckedProject, isPrivate, type ProjectStatus } from '../contract/report.ts'
import { visibleProjects } from './access.ts'
import { type Db, tx } from './db.ts'
import { HttpError } from './errors.ts'
import { personById } from './people.ts'
import { hashToken } from './secrets.ts'

type Known = { key_hash: string | null; approval: 'admin' | 'off' | null }
type Ref = CheckedProject & { was?: string; servers?: string[] }

const knownProject = (db: Db, id: string) =>
  db.prepare('SELECT key_hash, approval FROM project WHERE id = ?').get(id) as Known | undefined

// Whether a person who is not in the project yet joins it by this report, or has to wait. Whoever
// reports a new project brings its key. What an admin decided about the approval counts for more than
// what the report says.
function joins(db: Db, person: string, ref: Ref, key: string | null, known: Known | undefined): boolean {
  if (known && (key === null || key !== known.key_hash)) return false
  return (known?.approval ?? ref.approval) !== 'admin' || personById(db, person)?.admin === true
}

// The person's status in the project that they report or ask about, which they join if they may. It
// opens no transaction: the caller has one.
export function resolveProject(db: Db, person: string, ref: Ref, now: number): ProjectStatus {
  const servers = ref.servers ? JSON.stringify(ref.servers) : null // null leaves what is known
  if (isPrivate(ref.id)) {
    db.prepare(`INSERT INTO private_project (person, id, name, servers) VALUES (?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET name = excluded.name, servers = coalesce(excluded.servers, servers)`)
      .run(person, ref.id, ref.name, servers)
    return 'member'
  }

  const key = ref.key === undefined ? null : hashToken(ref.key)
  const known = knownProject(db, ref.id)
  const before = db.prepare('SELECT status FROM member WHERE project = ? AND person = ?').get(ref.id, person)?.status
  let status: ProjectStatus
  if (before === 'member' || before === 'removed') status = before
  else status = joins(db, person, ref, key, known) ? 'member' : 'pending'

  if (!known) {
    db.prepare('INSERT INTO project (id, name, key_hash, approval, created) VALUES (?, ?, ?, ?, ?)')
      .run(ref.id, ref.name, key, ref.approval ?? null, now)
  }
  db.prepare(`INSERT INTO member (project, person, status, key_hash, name, servers) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT DO UPDATE SET status = excluded.status, key_hash = excluded.key_hash, name = excluded.name,
      servers = coalesce(excluded.servers, servers)`)
    .run(ref.id, person, status, key, ref.name, servers)
  // Of a project that is known, a report changes the name only, and only a member's does.
  if (status === 'member') db.prepare('UPDATE project SET name = ? WHERE id = ?').run(ref.name, ref.id)

  // The project has its identity now: what this person had under its address moves to it, whatever
  // their status is. dropPrivate takes the row of the address away.
  if (ref.was !== undefined && isPrivate(ref.was))
    db.prepare('UPDATE session SET project = ? WHERE person = ? AND project = ?').run(ref.id, person, ref.was)
  return status
}

// Forgets the private projects in which this person has no session. It is for after a report is
// stored: before that, a project of the report can still be without its sessions.
export function dropPrivate(db: Db, person: string): void {
  db.prepare(`DELETE FROM private_project WHERE person = ?
    AND id NOT IN (SELECT project FROM session WHERE person = ? AND project IS NOT NULL)`).run(person, person)
}

type PersonInProject = { id: string; name: string | null; status: ProjectStatus; keyMatches: boolean }
export type ListedProject = {
  id: string
  name: string
  status: ProjectStatus | null // the viewer's own, null for an admin who is not in the project
  servers: string[] // those to which the viewer reports it: nobody else's are ever shown
  // For admins only, and not for private projects.
  approval?: 'admin' | null
  people?: PersonInProject[]
}

// The viewer's projects, and for an admin all that have an identity. Who waits or was removed gets
// back the name that they reported, and nothing that the server knows.
export function listProjects(db: Db, viewer: string): ListedProject[] {
  const admin = personById(db, viewer)?.admin === true
  const visible = visibleProjects(db, viewer)
  const list: ListedProject[] = []

  const rows = db.prepare(`SELECT p.id, p.name, p.approval, m.status, m.name AS reported, m.servers
    FROM project p LEFT JOIN member m ON m.project = p.id AND m.person = ?`).all(viewer)
  for (const row of rows) {
    const id = row.id as string
    const name = (visible.has(id) ? row.name : row.reported) as string | null
    if (name === null) continue // not theirs, or removed without ever having reported it
    list.push({
      id, name, status: row.status as ProjectStatus | null, servers: serversIn(row.servers),
      ...(admin && { approval: row.approval === 'admin' ? 'admin' : null, people: peopleIn(db, id) }),
    })
  }
  for (const row of db.prepare('SELECT id, name, servers FROM private_project WHERE person = ?').all(viewer))
    list.push({ id: row.id as string, name: row.name as string, status: 'member', servers: serversIn(row.servers) })
  return list.sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))
}

const serversIn = (json: unknown): string[] => json === null ? [] : JSON.parse(json as string)

// Says of a key only whether it is the project's.
function peopleIn(db: Db, project: string): PersonInProject[] {
  return db.prepare(`SELECT person.id, person.name, m.status, coalesce(m.key_hash = p.key_hash, 0) AS matches
    FROM member m JOIN project p ON p.id = m.project JOIN person ON person.id = m.person
    WHERE m.project = ? ORDER BY person.name COLLATE NOCASE, person.id`).all(project)
    .map(({ matches, ...person }) => ({ ...person, keyMatches: matches === 1 }) as PersonInProject)
}

// What follows is for admins. A private project is answered like one that is not there.
function refuseUnknown(db: Db, id: string): void {
  if (!knownProject(db, id)) throw new HttpError(404, 'This project is not there')
}

const NOT_IN_IT = 'This person is not in this project'

// Lets a person in or back in, or removes them. Who never reported the project can be added, too. Only
// who is in it or waits can be removed.
export function setStatus(db: Db, id: string, person: string, status: 'member' | 'removed'): void {
  tx(db, () => {
    refuseUnknown(db, id)
    if (!personById(db, person)) throw new HttpError(404, 'This person is not there')
    if (status === 'member') {
      db.prepare(`INSERT INTO member (project, person, status) VALUES (?, ?, 'member')
        ON CONFLICT DO UPDATE SET status = 'member'`).run(id, person)
      return
    }
    const { changes } = db.prepare("UPDATE member SET status = 'removed' WHERE project = ? AND person = ?").run(id, person)
    if (!changes) throw new HttpError(404, NOT_IN_IT)
  })
}

// approval: whether everybody who joins from now on needs an admin. acceptKeyOf: the person whose last
// reported key becomes the project's.
export function changeProject(
  db: Db, id: string, { approval, acceptKeyOf }: { approval?: 'admin' | null; acceptKeyOf?: string },
): void {
  tx(db, () => {
    refuseUnknown(db, id)
    if (approval !== undefined) db.prepare('UPDATE project SET approval = ? WHERE id = ?').run(approval ?? 'off', id)
    if (acceptKeyOf !== undefined) acceptKey(db, id, acceptKeyOf)
  })
}

// Lets the person in, and with them all who wait with the same key. Where joining needs an admin the
// key may be public, so there it lets in nobody but the person whom the admin named.
function acceptKey(db: Db, id: string, person: string): void {
  const found = db.prepare('SELECT status, key_hash FROM member WHERE project = ? AND person = ?').get(id, person)
  if (!found) throw new HttpError(404, NOT_IN_IT)
  if (found.status === 'removed') throw new HttpError(409, 'This person was removed. Let them back in first')
  if (found.key_hash === null) throw new HttpError(409, 'This person has reported no key')
  db.prepare('UPDATE project SET key_hash = ? WHERE id = ?').run(found.key_hash!, id)
  const all = knownProject(db, id)!.approval !== 'admin'
  db.prepare(`UPDATE member SET status = 'member' WHERE project = ? AND status = 'pending'
    AND (person = ? OR (? AND key_hash = ?))`).run(id, person, Number(all), found.key_hash!)
}

// Forgets the project and who is in it. Its sessions are then of no project, so only their owners see
// them. The next report starts it anew.
export function forgetProject(db: Db, id: string): void {
  tx(db, () => {
    refuseUnknown(db, id)
    db.prepare('UPDATE session SET project = NULL WHERE project = ?').run(id)
    db.prepare('DELETE FROM project WHERE id = ?').run(id)
  })
}
