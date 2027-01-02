// Who belongs to a project, and what the admins decide about it. Who sees what is in access.ts.
import { type CheckedProject, isPrivate, type ProjectStatus } from '../contract/report.ts'
import { mayManage, visibleProjects } from './access.ts'
import { type Db, dryRun, tx } from './db.ts'
import { HttpError } from './errors.ts'
import { hashToken } from './secrets.ts'

const MOST_PROJECTS = 300 // of one person, private ones not counted
const MOST_RENAMED = 300 // of one person

// Under which id a project stands that this person reports. One that they report under its address is
// the one with an identity, once a report of theirs has said that it became that: else it would jump
// between the two while one of their machines has not fetched the identity. It holds for this person
// alone, and says nothing of whether they are in the project.
export const standsAs = (db: Db, person: string, id: string): string => !isPrivate(id) ? id
  : db.prepare('SELECT project FROM renamed_project WHERE person = ? AND id = ?').get(person, id)?.project as string ?? id

// The person's status in a project that they have reported, by the id under which it stands. A private
// one is theirs alone.
export const statusIn = (db: Db, person: string, id: string): ProjectStatus =>
  isPrivate(id) ? 'member' : rowOf(db, id, person)!.status

// The person's status in the project that they report or ask about, which they join if they may. It
// opens no transaction: the caller has one.
export function resolveProject(
  db: Db, person: string, ref: CheckedProject & { was?: string; servers?: string[] }, now: number,
): ProjectStatus {
  const servers = ref.servers ? JSON.stringify(ref.servers) : null // null leaves what is known
  if (isPrivate(ref.id)) {
    // A machine that has not fetched the identity knows nothing better than what is known here.
    const known = standsAs(db, person, ref.id)
    if (known !== ref.id) return statusIn(db, person, known)
    db.prepare(`INSERT INTO private_project (person, id, name, servers) VALUES (?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET name = excluded.name, servers = coalesce(excluded.servers, servers)`)
      .run(person, ref.id, ref.name, servers)
    return 'member'
  }

  const key = ref.key === undefined ? null : hashToken(ref.key)
  // A new project has the key and the approval of its first report.
  db.prepare('INSERT INTO project (id, key_hash, approval, created) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING')
    .run(ref.id, key, ref.approval ?? null, now)
  if (!rowOf(db, ref.id, person)) refuseTooMany(db, person)
  // Another key than the project's takes nothing back that they showed before. Who was removed shows
  // nothing.
  db.prepare(`INSERT INTO member (project, person, key_hash, proved, name, named, servers, says_approval)
    SELECT id, :person, :key, iif(key_hash = :key, :key, NULL), :name,
      (SELECT coalesce(max(named), 0) + 1 FROM member WHERE project = :project), :servers, :says
    FROM project WHERE id = :project
    ON CONFLICT DO UPDATE SET key_hash = excluded.key_hash, name = excluded.name, named = excluded.named,
      servers = coalesce(excluded.servers, servers), says_approval = excluded.says_approval,
      proved = iif(removed, proved, coalesce(excluded.proved, proved))`)
    .run({ project: ref.id, person, key, name: ref.name, servers, says: Number(ref.approval === 'admin') })
  heedTheWord(db, ref.id)

  // The project has its identity now: what this person had under its address moves to it, whatever
  // their status is. dropPrivate takes the row of the address away.
  if (ref.was !== undefined && isPrivate(ref.was)) {
    db.prepare('UPDATE session SET project = ? WHERE person = ? AND project = ?').run(ref.id, person, ref.was)
    rename(db, person, ref.was, ref.id)
  }
  return statusIn(db, person, ref.id)
}

// The last word counts: a project can get another identity.
function rename(db: Db, person: string, id: string, project: string): void {
  const { changes } = db.prepare(`INSERT INTO renamed_project (person, id, project) VALUES (?, ?, ?)
    ON CONFLICT DO UPDATE SET project = excluded.project WHERE project <> excluded.project`).run(person, id, project)
  if (changes) db.prepare(`DELETE FROM renamed_project WHERE person = :person AND rowid NOT IN
    (SELECT rowid FROM renamed_project WHERE person = :person ORDER BY rowid DESC LIMIT :most)`)
    .run({ person, most: MOST_RENAMED })
}

type Row = { status: ProjectStatus; key_hash: string | null; key_matches: number }
const rowOf = (db: Db, project: string, person: string) =>
  db.prepare('SELECT status, key_hash, key_matches FROM membership WHERE project = ? AND person = ?')
    .get(project, person) as Row | undefined

// For a person who is about to have one more.
function refuseTooMany(db: Db, person: string): void {
  const { n } = db.prepare('SELECT count(*) AS n FROM member WHERE person = ?').get(person)!
  if (Number(n) >= MOST_PROJECTS) throw new HttpError(400, `One person can be in at most ${MOST_PROJECTS} projects`)
}

// Runs after every change of a project or its people. While no admin has decided, the word of whoever
// is in or has the project's key makes joining need an admin: the key may be public, and whoever came
// in by it may be anybody. Who was removed has no say.
function heedTheWord(db: Db, id: string): void {
  db.prepare(`UPDATE project SET approval = 'admin' WHERE id = ? AND approval IS NULL AND EXISTS
    (SELECT 1 FROM membership m WHERE m.project = project.id AND m.says_approval = 1
      AND (m.status = 'member' OR (m.status = 'pending' AND m.key_matches = 1)))`).run(id)
}

// For a person who became an admin of the server, and so is in where they waited. It opens no
// transaction: the caller has one.
export function heedNewAdmin(db: Db, person: string): void {
  for (const { project } of db.prepare('SELECT project FROM member WHERE person = ?').all(person))
    heedTheWord(db, project as string)
}

// Forgets the private projects in which this person has no session. It is for after a report is
// stored: before that, a project of the report can still be without its sessions.
export function dropPrivate(db: Db, person: string): void {
  db.prepare(`DELETE FROM private_project WHERE person = ?
    AND id NOT IN (SELECT project FROM session WHERE person = ? AND project IS NOT NULL)`).run(person, person)
}

type Approval = 'admin' | 'off' | null

type PersonInProject = {
  id: string
  name: string | null
  status: ProjectStatus
  letIn: boolean // by an admin, by name
  admin: boolean // of the server, and in by that
  hasKey: boolean // whether their last report had a key
  keyMatches: boolean // whether that key is the project's
  saysApproval: boolean // whether their last report says that joining needs the admin
  reportedName: string | null // what this person calls the project
}
export type ListedProject = {
  id: string
  name: string | null // null only for an admin, where nobody who is in has reported it
  status: ProjectStatus | null // the viewer's own, null for an admin who is not in the project
  servers: string[] // those to which the viewer reports it: nobody else's are ever shown
  // For admins only, and not for private projects.
  approval?: Approval
  people?: PersonInProject[]
}

// The name that was reported last among those who are in. It is worked out like who is in.
const NAME = `(SELECT n.name FROM membership n WHERE n.project = p.id AND n.status = 'member' AND n.name IS NOT NULL
  ORDER BY n.named DESC LIMIT 1)`

// A project that nobody has reported since it was forgotten is in nobody's list, and there is nothing
// to be done with it.
const REPORTED = 'EXISTS (SELECT 1 FROM member r WHERE r.project = p.id AND r.name IS NOT NULL)'

// The viewer's projects, and for an admin all that have an identity. Who waits or was removed gets
// back the name that they reported, and nothing that the server knows. people: whether an admin is also
// told who is in each project, or waits, which the wall does not show.
export function listProjects(db: Db, viewer: string, { people = true } = {}): ListedProject[] {
  const admin = mayManage(db, viewer)
  const visible = visibleProjects(db, viewer)
  const own = new Map(db.prepare('SELECT project, status, name, servers FROM membership WHERE person = ?').all(viewer)
    .map(row => [row.project as string, row]))
  const peopleIn = peopleReader(db)
  const list: ListedProject[] = []

  const rows = db.prepare(`SELECT p.id, p.approval, ${NAME} AS name FROM project p WHERE ${REPORTED}
    AND (:admin OR p.id IN (SELECT project FROM member WHERE person = :viewer))`).all({ admin: Number(admin), viewer })
  for (const row of rows) {
    const id = row.id as string
    const mine = own.get(id)
    const name = ((visible.has(id) ? row.name : null) ?? mine?.name ?? null) as string | null
    if (name === null && !admin) continue // nobody has told them a name for it
    list.push({
      id, name, status: (mine?.status ?? null) as ProjectStatus | null, servers: serversIn(mine?.servers ?? null),
      ...(admin && { approval: row.approval as Approval }),
      ...(admin && people && { people: peopleIn(id) }),
    })
  }
  for (const row of db.prepare('SELECT id, name, servers FROM private_project WHERE person = ?').all(viewer))
    list.push({ id: row.id as string, name: row.name as string, status: 'member', servers: serversIn(row.servers) })
  return list.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '') || (a.id < b.id ? -1 : 1))
}

const serversIn = (json: unknown): string[] => json === null ? [] : JSON.parse(json as string)

// Reads who is in a project, or was, or waits. Says of a key only whether it is the project's. The
// statement is prepared once, for however many projects are asked about.
function peopleReader(db: Db): (project: string) => PersonInProject[] {
  const people = db.prepare(`SELECT person.id, person.name, m.status, m.let_in, m.admin,
      m.key_hash IS NOT NULL AS has_key, m.key_matches, m.says_approval, m.name AS reported
    FROM membership m JOIN person ON person.id = m.person
    WHERE m.project = ? ORDER BY person.name COLLATE NOCASE, person.id`)
  return project => people.all(project)
    .map(({ let_in, admin, has_key, key_matches, says_approval, reported, ...person }) => ({
      ...person, letIn: let_in === 1, admin: admin === 1, hasKey: has_key === 1, keyMatches: key_matches === 1,
      saysApproval: says_approval === 1, reportedName: reported,
    }) as PersonInProject)
}

const NOT_IN_IT = 'This person is not in this project'
const REMOVED = 'This person was removed. Let them back in first'
const OTHER_KEY = 'Their key is not the project\'s. Accept their key, or let them in and keep the project\'s key'

// What an admin's change did, or as a trial would do.
export type Outcome = {
  approval: { before: Approval; after: Approval }
  key: 'same' | 'new' // new also where it is gone
  changes: {
    id: string
    name: string | null
    before: ProjectStatus | null // null: nothing is known of them in this project
    after: ProjectStatus | null
    stillSees: boolean // is out, and sees the work of those who are in all the same
  }[]
}

// What an admin does to a project, all of it or nothing. One that is not in their list is not there
// for them: a private one, and one that was forgotten. A trial does the same work, which is taken back
// once it is known what came of it.
function byAdmin(db: Db, id: string, trial: boolean, work: () => void): Outcome {
  const run = trial ? dryRun : tx
  return run(db, () => {
    if (!db.prepare(`SELECT 1 FROM project p WHERE p.id = ? AND ${REPORTED}`).get(id))
      throw new HttpError(404, 'This project is not there')
    const before = standingOf(db, id)
    work()
    heedTheWord(db, id)
    return outcomeOf(db, id, before)
  })
}

// Everybody on the server, also who has nothing to do with the project, so that two of these fit.
const standingOf = (db: Db, id: string) => ({
  ...db.prepare('SELECT approval, key_hash FROM project WHERE id = ?').get(id) as
    { approval: Approval; key_hash: string | null },
  people: db.prepare(`SELECT id, name,
      (SELECT status FROM membership m WHERE m.project = ? AND m.person = person.id) AS status
    FROM person ORDER BY name COLLATE NOCASE, id`).all(id) as
    { id: string; name: string | null; status: ProjectStatus | null }[],
})

function outcomeOf(db: Db, id: string, before: ReturnType<typeof standingOf>): Outcome {
  const after = standingOf(db, id)
  // Of a project that is forgotten there is nothing to be seen.
  const stillSees = (person: string, status: ProjectStatus | null) =>
    status !== null && status !== 'member' && visibleProjects(db, person).has(id)
  return {
    approval: { before: before.approval, after: after.approval },
    key: before.key_hash === after.key_hash ? 'same' : 'new',
    changes: after.people.flatMap(({ status, ...person }, i) => {
      const was = before.people[i]!.status
      return was === status ? [] : [{ ...person, before: was, after: status, stillSees: stillSees(person.id, status) }]
    }),
  }
}

// An admin who lets themselves in gets nothing by it: their role lets them in, and only as long as
// they have it.
function letIn(db: Db, id: string, person: string, by: string): void {
  if (person !== by) db.prepare('UPDATE member SET let_in = 1 WHERE project = ? AND person = ?').run(id, person)
}

// Lets a person in or back in, or removes them. Who never reported the project can be added, too. Only
// who is in it or waits can be removed. With keepKey it does not matter that their key is another.
export function setStatus(
  db: Db, id: string, person: string, status: 'member' | 'removed',
  { by, keepKey = false, trial = false }: { by: string; keepKey?: boolean; trial?: boolean },
): Outcome {
  return byAdmin(db, id, trial, () => {
    if (!db.prepare('SELECT 1 FROM person WHERE id = ?').get(person)) throw new HttpError(404, 'This person is not there')
    const row = rowOf(db, id, person)
    if (status === 'removed') {
      if (!row) throw new HttpError(404, NOT_IN_IT)
      db.prepare('UPDATE member SET removed = 1, let_in = 0, proved = NULL WHERE project = ? AND person = ?').run(id, person)
      return
    }
    if (!row) refuseTooMany(db, person)
    else if (row.key_hash !== null && !row.key_matches && !keepKey) throw new HttpError(409, OTHER_KEY)
    db.prepare('INSERT INTO member (project, person) VALUES (?, ?) ON CONFLICT DO UPDATE SET removed = 0').run(id, person)
    letIn(db, id, person, by)
  })
}

export type ProjectChanges = {
  acceptKeyOf?: string // the person whose last reported key becomes the project's
  approval?: 'admin' | null // whether joining needs an admin. It wins over what a new key brings
  letIn?: string[] // who stays in when it does
}

export function changeProject(db: Db, id: string, changes: ProjectChanges, by: string, trial = false): Outcome {
  const { acceptKeyOf, approval, letIn: people } = changes
  return byAdmin(db, id, trial, () => {
    if (people && approval !== 'admin') throw new HttpError(400, 'letIn goes only with approval: admin', 'letIn')
    if (acceptKeyOf !== undefined) acceptKey(db, id, acceptKeyOf, by)
    if (approval !== undefined) db.prepare('UPDATE project SET approval = ? WHERE id = ?').run(approval ?? 'off', id)
    for (const person of people ?? []) {
      presentIn(db, id, person)
      letIn(db, id, person, by)
    }
  })
}

// The row of somebody who is in or waits.
function presentIn(db: Db, id: string, person: string): Row {
  const row = rowOf(db, id, person)
  if (!row) throw new HttpError(404, NOT_IN_IT)
  if (row.status === 'removed') throw new HttpError(409, REMOVED)
  return row
}

// Whoever is in only by an older key waits from now on, until they report this one. Where an admin
// had switched the approval off, that was for the older key.
function acceptKey(db: Db, id: string, person: string, by: string): void {
  const key = presentIn(db, id, person).key_hash
  if (key === null) throw new HttpError(409, 'This person has reported no key')
  db.prepare(`UPDATE project SET key_hash = :key,
    approval = iif(approval = 'off' AND key_hash IS NOT :key, NULL, approval) WHERE id = :id`).run({ key, id })
  db.prepare('UPDATE member SET proved = key_hash WHERE project = ? AND key_hash = ?').run(id, key)
  letIn(db, id, person, by)
}

// Forgets all of the project but its id and who was removed. Its sessions are then of no project, so
// only their owners see them, and what is reported under its address stands for itself again. It has
// no key and joining needs an admin, so that nobody who was kept out can come in by reporting it first.
export function forgetProject(db: Db, id: string, trial = false): Outcome {
  return byAdmin(db, id, trial, () => {
    db.prepare('UPDATE session SET project = NULL WHERE project = ?').run(id)
    db.prepare('DELETE FROM renamed_project WHERE project = ?').run(id)
    db.prepare('DELETE FROM member WHERE project = ? AND NOT removed').run(id)
    db.prepare(`UPDATE member SET key_hash = NULL, proved = NULL, says_approval = 0, name = NULL, named = NULL,
      servers = NULL WHERE project = ?`).run(id)
    db.prepare("UPDATE project SET key_hash = NULL, approval = 'admin' WHERE id = ?").run(id)
  })
}
