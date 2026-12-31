// Who belongs to a project, and what the admins decide about it. Who sees what is in access.ts.
import { type CheckedProject, isPrivate, type ProjectStatus } from '../contract/report.ts'
import { mayManage, visibleProjects } from './access.ts'
import { type Db, tx } from './db.ts'
import { HttpError } from './errors.ts'
import { hashToken } from './secrets.ts'

const MOST_PROJECTS = 300 // of one person, private ones not counted

// The person's status in the project that they report or ask about, which they join if they may. It
// opens no transaction: the caller has one.
export function resolveProject(
  db: Db, person: string, ref: CheckedProject & { was?: string; servers?: string[] }, now: number,
): ProjectStatus {
  const servers = ref.servers ? JSON.stringify(ref.servers) : null // null leaves what is known
  if (isPrivate(ref.id)) {
    db.prepare(`INSERT INTO private_project (person, id, name, servers) VALUES (?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET name = excluded.name, servers = coalesce(excluded.servers, servers)`)
      .run(person, ref.id, ref.name, servers)
    return 'member'
  }

  const key = ref.key === undefined ? null : hashToken(ref.key)
  const saysApproval = ref.approval === 'admin'
  // A new project has the key and the approval of its first report.
  db.prepare('INSERT INTO project (id, key_hash, approval, created) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING')
    .run(ref.id, key, ref.approval ?? null, now)
  const project = db.prepare('SELECT key_hash, approval FROM project WHERE id = ?').get(ref.id)!
  const rightKey = key !== null && key === project.key_hash

  // Who is in stays in, and who was removed stays out. Anybody else needs the right key, and an
  // admin where joining needs one. The server's own admins need neither.
  const before = statusIn(db, ref.id, person)
  if (!before) refuseTooMany(db, person)
  let status = before ?? 'pending'
  if (status === 'pending' && (mayManage(db, person) || (rightKey && project.approval !== 'admin'))) status = 'member'
  db.prepare(`INSERT INTO member (project, person, status, key_hash, name, servers, says_approval)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT DO UPDATE SET status = excluded.status, key_hash = excluded.key_hash, name = excluded.name,
      servers = coalesce(excluded.servers, servers), says_approval = excluded.says_approval`)
    .run(ref.id, person, status, key, ref.name, servers, Number(saysApproval))
  if (saysApproval && rightKey && project.approval === null) {
    requireApproval(db, ref.id)
    status = statusIn(db, ref.id, person)!
  }
  if (status === 'member') db.prepare('UPDATE project SET name = ? WHERE id = ?').run(ref.name, ref.id)

  // The project has its identity now: what this person had under its address moves to it, whatever
  // their status is. dropPrivate takes the row of the address away.
  if (ref.was !== undefined && isPrivate(ref.was))
    db.prepare('UPDATE session SET project = ? WHERE person = ? AND project = ?').run(ref.id, person, ref.was)
  return status
}

const statusIn = (db: Db, project: string, person: string) =>
  db.prepare('SELECT status FROM member WHERE project = ? AND person = ?').get(project, person)?.status as
    ProjectStatus | undefined

// For a person who is about to be in one more.
function refuseTooMany(db: Db, person: string): void {
  const { n } = db.prepare('SELECT count(*) AS n FROM member WHERE person = ?').get(person)!
  if (Number(n) >= MOST_PROJECTS) throw new HttpError(400, `One person can be in at most ${MOST_PROJECTS} projects`)
}

// For a project whose key turns out to be public. Whoever came in by the key alone may be anybody, so
// they wait for an admin like all who come later. Whom an admin let in stays, and so do the admins.
function requireApproval(db: Db, id: string): void {
  db.prepare("UPDATE project SET approval = 'admin' WHERE id = ?").run(id)
  db.prepare(`UPDATE member SET status = 'pending' WHERE project = ? AND status = 'member' AND let_in = 0
    AND person NOT IN (SELECT id FROM person WHERE admin = 1)`).run(id)
  settleName(db, id)
}

// For a person who is no admin of the server any more. Where only that role made them a member, they
// wait like anybody: where joining needs an admin, or their key is not the project's. It opens no
// transaction: the caller has one.
export function endMembershipsByRole(db: Db, person: string): void {
  const ended = db.prepare(`UPDATE member SET status = 'pending'
    WHERE person = ? AND status = 'member' AND let_in = 0 AND EXISTS (SELECT 1 FROM project p WHERE p.id = member.project
      AND (p.approval = 'admin' OR member.key_hash IS NULL OR member.key_hash IS NOT p.key_hash))
    RETURNING project`).all(person)
  for (const { project } of ended) settleName(db, project as string)
}

// After members came or went. The project keeps its name while a member calls it so. Else it has the
// name that another member reported, or none: what somebody outside calls it is not shown to members.
function settleName(db: Db, id: string): void {
  db.prepare(`UPDATE project SET name = (SELECT m.name FROM member m
      WHERE m.project = project.id AND m.status = 'member' AND m.name IS NOT NULL
      ORDER BY m.name = project.name DESC, m.rowid LIMIT 1)
    WHERE id = ?`).run(id)
}

// Forgets the private projects in which this person has no session. It is for after a report is
// stored: before that, a project of the report can still be without its sessions.
export function dropPrivate(db: Db, person: string): void {
  db.prepare(`DELETE FROM private_project WHERE person = ?
    AND id NOT IN (SELECT project FROM session WHERE person = ? AND project IS NOT NULL)`).run(person, person)
}

type PersonInProject = {
  id: string
  name: string | null
  status: ProjectStatus
  keyMatches: boolean
  letIn: boolean // by an admin, and not by the key alone
  reportedName: string | null // what this person calls the project
}
export type ListedProject = {
  id: string
  name: string
  status: ProjectStatus | null // the viewer's own, null for an admin who is not in the project
  servers: string[] // those to which the viewer reports it: nobody else's are ever shown
  // For admins only, and not for private projects.
  approval?: 'admin' | null
  people?: PersonInProject[]
}

// A project's name for an admin. Where no member has reported one, it is what somebody else calls it,
// first of all who waits. With none at all the project was forgotten, and nobody has reported it since.
const NAME_FOR_ADMINS = `coalesce(p.name, (SELECT o.name FROM member o WHERE o.project = p.id AND o.name IS NOT NULL
  ORDER BY o.status = 'pending' DESC, o.rowid LIMIT 1))`

// The viewer's projects, and for an admin all that have an identity. Who waits or was removed gets
// back the name that they reported, and nothing that the server knows.
export function listProjects(db: Db, viewer: string): ListedProject[] {
  const admin = mayManage(db, viewer)
  const visible = visibleProjects(db, viewer)
  const list: ListedProject[] = []

  const rows = db.prepare(`SELECT p.id, p.name, ${NAME_FOR_ADMINS} AS for_admins, p.approval,
      m.status, m.name AS reported, m.servers
    FROM project p LEFT JOIN member m ON m.project = p.id AND m.person = ?`).all(viewer)
  for (const row of rows) {
    const id = row.id as string
    const name = (admin ? row.for_admins : visible.has(id) ? row.name : row.reported) as string | null
    if (name === null) continue // not theirs, or nobody has told them a name for it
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
  return db.prepare(`SELECT person.id, person.name, m.status, coalesce(m.key_hash = p.key_hash, 0) AS matches,
      m.let_in, m.name AS reported
    FROM member m JOIN project p ON p.id = m.project JOIN person ON person.id = m.person
    WHERE m.project = ? ORDER BY person.name COLLATE NOCASE, person.id`).all(project)
    .map(({ matches, let_in, reported, ...person }) =>
      ({ ...person, keyMatches: matches === 1, letIn: let_in === 1, reportedName: reported }) as PersonInProject)
}

// What follows is for admins. A project that is not in their list is not there for them: a private one,
// and one that was forgotten.
function refuseUnknown(db: Db, id: string): void {
  const found = db.prepare(`SELECT 1 FROM project p WHERE p.id = ? AND ${NAME_FOR_ADMINS} IS NOT NULL`).get(id)
  if (!found) throw new HttpError(404, 'This project is not there')
}

const NOT_IN_IT = 'This person is not in this project'

// Lets a person in or back in, or removes them. Who never reported the project can be added, too. Only
// who is in it or waits can be removed.
export function setStatus(db: Db, id: string, person: string, status: 'member' | 'removed'): void {
  tx(db, () => {
    refuseUnknown(db, id)
    if (!db.prepare('SELECT 1 FROM person WHERE id = ?').get(person)) throw new HttpError(404, 'This person is not there')
    const before = statusIn(db, id, person)
    if (!before && status === 'removed') throw new HttpError(404, NOT_IN_IT)
    if (!before) refuseTooMany(db, person)
    db.prepare(`INSERT INTO member (project, person, status, let_in) VALUES (?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET status = excluded.status, let_in = excluded.let_in`)
      .run(id, person, status, Number(status === 'member'))
    settleName(db, id)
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

// Lets the person in, and with them all who wait with the same key. Where joining needs an admin, or
// somebody with this key said that it does, the key may be public: then nobody else comes in with it.
function acceptKey(db: Db, id: string, person: string): void {
  const found = db.prepare('SELECT status, key_hash FROM member WHERE project = ? AND person = ?').get(id, person)
  if (!found) throw new HttpError(404, NOT_IN_IT)
  if (found.status === 'removed') throw new HttpError(409, 'This person was removed. Let them back in first')
  const key = found.key_hash as string | null
  if (key === null) throw new HttpError(409, 'This person has reported no key')
  db.prepare('UPDATE project SET key_hash = ? WHERE id = ?').run(key, id)

  const approval = () => db.prepare('SELECT approval FROM project WHERE id = ?').get(id)!.approval
  const said = db.prepare('SELECT 1 FROM member WHERE project = ? AND key_hash = ? AND says_approval = 1').get(id, key)
  if (approval() === null && said) requireApproval(db, id)
  db.prepare("UPDATE member SET status = 'member', let_in = 1 WHERE project = ? AND person = ?").run(id, person)
  settleName(db, id) // before the others come in: this is the person whom the admin named
  if (approval() !== 'admin') {
    db.prepare("UPDATE member SET status = 'member' WHERE project = ? AND status = 'pending' AND key_hash = ?")
      .run(id, key)
  }
}

// Forgets all of the project but its id and who was removed. Its sessions are then of no project, so
// only their owners see them. It has no key and joining needs an admin, so that nobody who was kept
// out can come in by reporting it first.
export function forgetProject(db: Db, id: string): void {
  tx(db, () => {
    refuseUnknown(db, id)
    db.prepare('UPDATE session SET project = NULL WHERE project = ?').run(id)
    db.prepare("DELETE FROM member WHERE project = ? AND status <> 'removed'").run(id)
    db.prepare(`UPDATE member SET key_hash = NULL, name = NULL, servers = NULL, let_in = 0, says_approval = 0
      WHERE project = ?`).run(id)
    db.prepare("UPDATE project SET name = NULL, key_hash = NULL, approval = 'admin' WHERE id = ?").run(id)
  })
}
