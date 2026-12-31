import { describe, expect, test } from 'vitest'
import type { Report, ReportedSession } from '../../contract/report.ts'
import { maySee } from '../../server/access.ts'
import type { Db } from '../../server/db.ts'
import { applyReport } from '../../server/intake.ts'
import { createKey } from '../../server/keys.ts'
import { type ListedProject, resolveProject } from '../../server/projects.ts'
import { hashToken } from '../../server/secrets.ts'
import { addPerson, memoryDb, signedIn, startApp } from '../helpers.ts'

const t0 = 1_800_000_000_000
const at = '2026-12-31T10:00:00Z'
const P = '3f2b8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b10'
const K = 'wbp_right'
const OTHER = 'wbp_other'
const X = 'addr:0123abc'

type Ref = Parameters<typeof resolveProject>[2]
const ref = (more: Partial<Ref> = {}): Ref => ({ id: P, name: 'Orchard', ...more })

const projectRow = (db: Db, id = P) => db.prepare('SELECT * FROM project WHERE id = ?').get(id)
const memberRow = (db: Db, person: string, id = P) =>
  db.prepare('SELECT * FROM member WHERE project = ? AND person = ?').get(id, person)
const count = (db: Db, table: string) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n
const setStatus = (db: Db, person: string, status: string) =>
  db.prepare('UPDATE member SET status = ? WHERE person = ?').run(status, person)

function setUp() {
  const db = memoryDb()
  const admin = addPerson(db, 'Admin')
  db.prepare('UPDATE person SET admin = 1 WHERE id = ?').run(admin)
  const join = (person: string, more: Partial<Ref> = {}) => resolveProject(db, person, ref(more), t0)
  return { db, admin, ana: addPerson(db, 'Ana'), marko: addPerson(db, 'Marko'), join }
}

describe('a project that nobody reported yet', () => {
  test.each([
    [{ key: K }, 'member', null],
    [{ key: K, approval: 'admin' }, 'pending', 'admin'],
    [{}, 'pending', null], // without a key it proves nothing
    [{ approval: 'admin' }, 'pending', 'admin'],
  ] as const)('exists from its first report, %j, and who reports it is %s', (more, status, approval) => {
    const { db, ana, admin, join } = setUp()
    expect(join(ana, more)).toBe(status)
    const hash = 'key' in more ? hashToken(K) : null
    expect(projectRow(db)).toMatchObject({ key_hash: hash, approval, created: t0 })
    expect(memberRow(db, ana)).toMatchObject({
      status, key_hash: hash, name: 'Orchard', let_in: 0, says_approval: 'approval' in more ? 1 : 0,
    })
    expect(join(admin, { ...more, id: 'LAMP' })).toBe('member')
    expect(projectRow(db, 'LAMP')).toMatchObject({ key_hash: hash, approval })
    expect(memberRow(db, admin, 'LAMP')).toMatchObject({ status: 'member', let_in: 0 })
  })

  test('without a key lets nobody in, with a key or without, but admins', () => {
    const { db, admin, ana, marko, join } = setUp()
    join(ana)
    for (const more of [{}, { key: K }]) {
      expect(join(ana, more)).toBe('pending')
      expect(join(marko, more)).toBe('pending')
      expect(join(admin, more)).toBe('member')
    }
    expect(projectRow(db)!.key_hash).toBeNull()
  })
})

describe('a project that is known', () => {
  test('takes in who has its key', () => {
    const { ana, marko, join } = setUp()
    join(ana, { key: K })
    expect(join(marko, { key: K })).toBe('member')
  })

  test.each([[OTHER, hashToken(OTHER)], [undefined, null]])('lets who reports the key %s wait, but not an admin', (key, hash) => {
    const { db, admin, ana, marko, join } = setUp()
    join(ana, { key: K })
    expect(join(marko, { key })).toBe('pending')
    expect(join(admin, { key })).toBe('member')
    for (const person of [marko, admin]) expect(memberRow(db, person)).toMatchObject({ key_hash: hash, let_in: 0 })
    expect(projectRow(db)!.key_hash).toBe(hashToken(K))
  })

  test('takes in who waited once they report its key', () => {
    const { ana, marko, join } = setUp()
    join(ana, { key: K })
    join(marko, { key: OTHER })
    expect(join(marko, { key: K })).toBe('member')
  })

  test('with approval lets who has its key wait, however often they report', () => {
    const { ana, admin, marko, join } = setUp()
    join(admin, { key: K, approval: 'admin' })
    // The approval is the project's, also where the report says nothing of it.
    for (const approval of ['admin', undefined] as const) {
      expect(join(ana, { key: K, approval })).toBe('pending')
      expect(join(marko, { key: K, approval })).toBe('pending')
    }
  })

  test.each([OTHER, undefined])('keeps a member who reports the key %s, and its own key', (key) => {
    const { db, ana, marko, join } = setUp()
    join(ana, { key: K })
    join(marko, { key: K })
    expect(join(marko, { key })).toBe('member')
    expect(memberRow(db, marko)).toMatchObject({ status: 'member', key_hash: key ? hashToken(key) : null })
    expect(projectRow(db)!.key_hash).toBe(hashToken(K))
  })

  test('does not take back who was removed, not even an admin', () => {
    const { db, admin, ana, marko, join } = setUp()
    for (const person of [ana, marko, admin]) join(person, { key: K })
    for (const person of [marko, admin]) {
      setStatus(db, person, 'removed')
      expect(join(person, { key: K })).toBe('removed')
      expect(memberRow(db, person)!.status).toBe('removed')
    }
  })

  test('has the name that a member reported last', () => {
    const { db, ana, marko, join } = setUp()
    join(ana, { key: K, name: 'Orchard' })
    join(marko, { key: OTHER, name: 'Marko\'s name' })
    expect(projectRow(db)!.name).toBe('Orchard')
    expect(memberRow(db, marko)!.name).toBe('Marko\'s name')
    setStatus(db, marko, 'removed')
    join(marko, { key: K, name: 'Another' })
    expect(projectRow(db)!.name).toBe('Orchard')
    expect(memberRow(db, marko)!.name).toBe('Another')
    join(ana, { key: K, name: 'Old Orchard' })
    expect(projectRow(db)!.name).toBe('Old Orchard')
  })

  test('has no name as long as nobody who reported it is a member', () => {
    const { db, ana, join } = setUp()
    join(ana)
    expect(projectRow(db)!.name).toBeNull()
  })

  test('keeps the servers of each person, also when a check says nothing of them', () => {
    const { db, ana, marko, join } = setUp()
    join(ana, { key: K, servers: ['https://ana.example.com'] })
    join(marko, { key: K })
    join(ana, { key: K })
    expect(JSON.parse(memberRow(db, ana)!.servers as string)).toEqual(['https://ana.example.com'])
    expect(memberRow(db, marko)!.servers).toBeNull()
    join(ana, { key: K, servers: [] })
    expect(memberRow(db, ana)!.servers).toBe('[]')
  })
})

describe('the first report with the right key that says that joining needs the admin', () => {
  const statuses = (db: Db, people: string[]) => people.map(person => memberRow(db, person)?.status)

  function team() {
    const { db, admin, ana, marko, join } = setUp()
    const [letIn, removed] = ['LetIn', 'Removed'].map(name => addPerson(db, name)) as [string, string]
    for (const person of [ana, marko, admin, letIn, removed]) join(person, { key: K })
    db.prepare('UPDATE member SET let_in = 1 WHERE person = ?').run(letIn)
    setStatus(db, removed, 'removed')
    return { db, join, ana, marko, people: [ana, marko, admin, letIn, removed] }
  }
  const BEFORE = ['member', 'member', 'member', 'member', 'removed']
  const AFTER = ['pending', 'pending', 'member', 'member', 'removed']

  test('lets all wait whom no admin let in, but admins', () => {
    for (const reporter of [0, 1, 2, 3, 4]) {
      const { db, join, people } = team()
      expect(join(people[reporter]!, { key: K, approval: 'admin' })).toBe(AFTER[reporter])
      expect(projectRow(db)!.approval).toBe('admin')
      expect(statuses(db, people)).toEqual(AFTER)
    }
  })

  test('lets a new person wait too', () => {
    const { db, join, people } = team()
    const guest = addPerson(db, 'Guest')
    expect(join(guest, { key: K, approval: 'admin' })).toBe('pending')
    expect(statuses(db, people)).toEqual(AFTER)
  })

  test.each([OTHER, undefined])('changes nothing with the key %s', (key) => {
    const { db, join, people, ana } = team()
    expect(join(ana, { key, approval: 'admin' })).toBe('member')
    expect(projectRow(db)!.approval).toBeNull()
    expect(statuses(db, people)).toEqual(BEFORE)
  })

  test.each(['admin', 'off'])('changes nothing once an admin decided: %s', (approval) => {
    const { db, join, people, ana } = team()
    db.prepare('UPDATE project SET approval = ?').run(approval)
    expect(join(ana, { key: K, approval: 'admin' })).toBe('member')
    expect(projectRow(db)!.approval).toBe(approval)
    expect(statuses(db, people)).toEqual(BEFORE)
  })

  test('takes the name away that only somebody who now waits had reported', () => {
    const { db, join, ana, marko, people } = team()
    join(people[3]!, { key: K, name: 'Orchard of who was let in' })
    join(ana, { key: K, name: 'Ana\'s name' })
    join(marko, { key: K, approval: 'admin' })
    expect(projectRow(db)!.name).toBe('Orchard') // the server's admin reported this one first
  })
})

test('one person is in at most 300 projects', async () => {
  const { app, db } = await startApp({ now: () => t0 })
  const admin = signedIn(app, { name: 'Admin', admin: true })
  const [ana, marko] = [addPerson(db, 'Ana'), addPerson(db, 'Marko')]
  const some = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) => ({ id: `p${from + i}`, name: 'Orchard', key: K }))
  const send = (person: string, seq: number, projects: Report['projects']) => applyReport(db, person,
    { v: 1, reporter: { id: 'r1', seq, version: '0.1.0', scope: 'everything' }, projects, sessions: [], ended: [] }, t0)
  for (const n of [0, 1, 2]) send(ana, n + 1, some(n * 100, 100))
  const MOST = { statusCode: 400, message: 'One person can be in at most 300 projects' }
  expect(() => send(ana, 4, [...some(0, 1).map(p => ({ ...p, name: 'New' })), ...some(300, 1)]))
    .toThrow(expect.objectContaining(MOST))
  expect([count(db, 'member'), count(db, 'project')]).toEqual([300, 300])
  expect(projectRow(db, 'p0')!.name).toBe('Orchard')
  // Those that are known go on, private ones do not count, and another person has their own.
  expect(send(ana, 4, [...some(0, 99), { id: X, name: 'notes' }]).projects).toHaveLength(100)
  expect(send(marko, 1, some(300, 1)).projects).toEqual([{ id: 'p300', status: 'member' }])

  const res = await app.inject({
    method: 'PUT', url: `/api/v1/projects/p300/people/${ana}`, payload: { status: 'member' }, headers: { cookie: admin.cookie },
  })
  expect([res.statusCode, res.json()]).toEqual([400, { error: MOST.message }])
  expect(memberRow(db, ana, 'p300')).toBeUndefined()
})

describe('a project without an identity', () => {
  const s = (id: string, project?: string): ReportedSession =>
    ({ id, kind: 'interactive', state: 'working', since: at, startedAt: at, summary: 'notes', project })
  const report = (seq: number, sessions: ReportedSession[], projects: Report['projects'], reporter = 'r1'): Report =>
    ({ v: 1, reporter: { id: reporter, seq, version: '0.1.0', scope: 'everything' }, projects, sessions, ended: [] })
  const address = (name = 'orchard-specs') => ({ id: X, name })
  const known = (db: Db, person: string) =>
    db.prepare('SELECT id, name FROM private_project WHERE person = ? ORDER BY id').all(person).map(r => ({ ...r }))
  const projectOf = (db: Db, person: string, id: string) =>
    db.prepare('SELECT project FROM session WHERE person = ? AND id = ?').get(person, id)!.project

  test('is private: two people with the same address share no row', () => {
    const { db, ana, marko } = setUp()
    for (const [person, name] of [[ana, 'Ana\'s'], [marko, 'Marko\'s']] as const)
      expect(applyReport(db, person, report(1, [s('a', X)], [address(name)]), t0).projects)
        .toEqual([{ id: X, status: 'member' }])
    expect([count(db, 'project'), count(db, 'member')]).toEqual([0, 0])
    expect(known(db, ana)).toEqual([{ id: X, name: 'Ana\'s' }])
    expect(known(db, marko)).toEqual([{ id: X, name: 'Marko\'s' }])
  })

  test('goes with the last session that its person has in it', () => {
    const { db, ana, marko } = setUp()
    for (const person of [ana, marko]) applyReport(db, person, report(1, [s('a', X)], [address()]), t0)
    applyReport(db, ana, report(2, [], [address()]), t0)
    expect(known(db, ana)).toEqual([])
    expect(known(db, marko)).toHaveLength(1)
  })

  test('hands this person\'s sessions, and nobody else\'s, to the project that it was', () => {
    const { db, ana, marko } = setUp()
    for (const person of [ana, marko]) {
      applyReport(db, person, report(1, [s('a', X)], [address()], 'r1'), t0)
      applyReport(db, person, report(1, [s('b', X), s('c')], [address()], 'r2'), t0)
    }
    applyReport(db, ana, report(2, [], [ref({ key: K, was: X })], 'r3'), t0)
    expect(['a', 'b', 'c'].map(id => projectOf(db, ana, id))).toEqual([P, P, null])
    expect(['a', 'b', 'c'].map(id => projectOf(db, marko, id))).toEqual([X, X, null])
    expect(known(db, ana)).toEqual([])
    expect(known(db, marko)).toHaveLength(1)
  })

  test.each(['pending', 'removed'])('hands them over also to a project where the person is %s', (status) => {
    const { db, ana, marko, join } = setUp()
    join(ana, { key: K })
    join(marko, { key: OTHER })
    setStatus(db, marko, status)
    applyReport(db, marko, report(1, [s('a', X)], [address()], 'r1'), t0)
    expect(applyReport(db, marko, report(1, [], [ref({ key: OTHER, was: X })], 'r2'), t0).projects)
      .toEqual([{ id: P, status }])
    expect(projectOf(db, marko, 'a')).toBe(P)
    expect(known(db, marko)).toEqual([])
  })

  test('stays while another clone still has no identity, in whatever order they are reported', () => {
    for (const projects of [[address(), ref({ key: K, was: X })], [ref({ key: K, was: X }), address()]]) {
      const { db, ana } = setUp()
      applyReport(db, ana, report(1, [s('a', P), s('b', X)], projects), t0)
      expect([projectOf(db, ana, 'a'), projectOf(db, ana, 'b')]).toEqual([P, X])
      expect(known(db, ana)).toEqual([{ id: X, name: 'orchard-specs' }])
    }
  })

  test('is the only kind that hands sessions over', () => {
    const { db, ana } = setUp()
    applyReport(db, ana, report(1, [s('a', 'LAMP')], [{ id: 'LAMP', name: 'Lantern' }]), t0)
    applyReport(db, ana, report(1, [], [ref({ key: K, was: 'LAMP' })], 'r2'), t0)
    expect(projectOf(db, ana, 'a')).toBe('LAMP')
  })

  test('goes with its person', () => {
    const { db, ana, marko } = setUp()
    for (const person of [ana, marko]) applyReport(db, person, report(1, [s('a', X)], [address()]), t0)
    db.prepare('DELETE FROM person WHERE id = ?').run(ana)
    expect(db.prepare('SELECT person FROM private_project').all().map(r => r.person)).toEqual([marko])
  })
})

describe('the routes', () => {
  type Method = 'GET' | 'PUT' | 'PATCH' | 'DELETE'
  const LIST = '/api/v1/projects'
  const url = (id: string, person?: string) =>
    `${LIST}/${encodeURIComponent(id)}${person === undefined ? '' : `/people/${person}`}`

  async function server() {
    const { app, db } = await startApp({ now: () => t0 })
    const admin = signedIn(app, { name: 'Admin', admin: true })
    const [ana, marko, guest] = ['Ana', 'Marko', 'Guest'].map(name => signedIn(app, name)) as
      [typeof admin, typeof admin, typeof admin]
    const send = async (cookie: string, method: Method, to: string, payload?: object) => {
      const res = await app.inject({ method, url: to, payload, headers: { cookie } })
      return [res.statusCode, res.json()] as [number, any]
    }
    const as = (method: Method, to: string, payload?: object) => send(admin.cookie, method, to, payload)
    const list = async (who: { cookie: string }) => (await send(who.cookie, 'GET', LIST))[1]
    const join = (who: { id: string }, more: Partial<Ref> = {}) => resolveProject(db, who.id, ref(more), t0)
    const status = (who: { id: string }) => memberRow(db, who.id)?.status
    return { app, db, admin, ana, marko, guest, send, as, list, join, status }
  }
  const OK = [200, { ok: true }]

  test('show each person their own projects, with their own status and servers', async () => {
    const { ana, marko, guest, list, join } = await server()
    join(ana, { key: K, servers: ['https://ana.example.com'] })
    join(marko, { key: K, name: 'Orchard' })
    join(marko, { id: X, name: 'garden-notes', servers: ['https://marko.example.com'] })
    join(ana, { id: 'LAMP', name: 'Lantern', key: K })
    expect(await list(ana)).toEqual([
      { id: 'LAMP', name: 'Lantern', status: 'member', servers: [] },
      { id: P, name: 'Orchard', status: 'member', servers: ['https://ana.example.com'] },
    ])
    expect(await list(marko)).toEqual([
      { id: X, name: 'garden-notes', status: 'member', servers: ['https://marko.example.com'] },
      { id: P, name: 'Orchard', status: 'member', servers: [] },
    ])
    expect(await list(guest)).toEqual([])
  })

  test('show who waits or was removed the name that they reported, and nothing else', async () => {
    const { ana, marko, guest, as, list, join } = await server()
    join(ana, { key: K, name: 'Orchard' })
    join(marko, { key: OTHER, name: 'Marko\'s name' })
    join(guest, { key: K, name: 'Guest\'s name' })
    await as('PUT', url(P, guest.id), { status: 'removed' })
    join(ana, { key: K, name: 'Secret new name' })
    expect(await list(marko)).toEqual([{ id: P, name: 'Marko\'s name', status: 'pending', servers: [] }])
    expect(await list(guest)).toEqual([{ id: P, name: 'Guest\'s name', status: 'removed', servers: [] }])
  })

  test('show an admin every project with an identity, and no key and no server of another', async () => {
    const { app, admin, ana, marko, guest, as, list, join } = await server()
    join(ana, { key: K, servers: ['https://ana.example.com'] })
    join(marko, { key: OTHER, name: 'Marko\'s name' })
    await as('PUT', url(P, guest.id), { status: 'member' })
    join(guest, { id: 'LAMP', name: 'Lantern', approval: 'admin' })
    join(guest, { id: X, name: 'guest-notes' })
    join(admin, { id: X, name: 'admin-notes' })
    expect(await list(admin)).toEqual([
      { id: X, name: 'admin-notes', status: 'member', servers: [] },
      { id: 'LAMP', name: 'Lantern', status: null, servers: [], approval: 'admin',
        people: [{ id: guest.id, name: 'Guest', status: 'pending', keyMatches: false, letIn: false, reportedName: 'Lantern' }] },
      { id: P, name: 'Orchard', status: null, servers: [], approval: null,
        people: [
          { id: ana.id, name: 'Ana', status: 'member', keyMatches: true, letIn: false, reportedName: 'Orchard' },
          { id: guest.id, name: 'Guest', status: 'member', keyMatches: false, letIn: true, reportedName: null },
          { id: marko.id, name: 'Marko', status: 'pending', keyMatches: false, letIn: false, reportedName: 'Marko\'s name' },
        ] },
    ])
    const { body } = await app.inject({ url: LIST, headers: { cookie: admin.cookie } })
    for (const secret of [K, OTHER, hashToken(K), hashToken(OTHER), 'ana.example.com', 'guest-notes'])
      expect(body).not.toContain(secret)
  })

  test('show who waits to no member, and their name for the project neither', async () => {
    const { app, ana, marko, guest, as, list, join } = await server()
    join(marko, { name: 'Marko\'s name' })
    await as('PUT', url(P, guest.id), { status: 'member' })
    // Guest is in, but nobody who is in has told a name yet.
    expect(await list(guest)).toEqual([])
    await as('PUT', url(P, marko.id), { status: 'removed' })
    expect(await list(guest)).toEqual([])
    join(ana, { name: 'Orchard' })
    expect(await as('PUT', url(P, ana.id), { status: 'member' })).toEqual(OK)
    const { body } = await app.inject({ url: LIST, headers: { cookie: guest.cookie } })
    expect(JSON.parse(body)).toEqual([{ id: P, name: 'Orchard', status: 'member', servers: [] }])
  })

  test('name a project after who is let in, unless a member has named it', async () => {
    const { db, ana, marko, guest, as, join } = await server()
    join(ana, { key: K, name: 'Ana\'s name' })
    join(marko, { key: OTHER, name: 'Marko\'s name' })
    join(guest, { key: OTHER, name: 'Guest\'s name' })
    const other = { id: addPerson(db, 'Other') }
    join(other, { key: K, name: 'The newest name' })
    await as('PUT', url(P, marko.id), { status: 'member' })
    expect(projectRow(db)!.name).toBe('The newest name')
    await as('PATCH', url(P), { acceptKeyOf: guest.id })
    expect(projectRow(db)!.name).toBe('The newest name')
    // A name goes with the last member who reported it.
    await as('PUT', url(P, other.id), { status: 'removed' })
    expect(projectRow(db)!.name).toBe('Ana\'s name')
    await as('PUT', url(P, ana.id), { status: 'removed' })
    expect(projectRow(db)!.name).toBe('Marko\'s name')
    for (const who of [marko, guest]) await as('PUT', url(P, who.id), { status: 'removed' })
    expect(projectRow(db)!.name).toBeNull()

    join(marko, { id: 'LAMP', name: 'Marko\'s lantern' })
    join(guest, { id: 'LAMP', key: K, name: 'Guest\'s lantern' })
    await as('PATCH', url('LAMP'), { acceptKeyOf: guest.id })
    expect(projectRow(db, 'LAMP')!.name).toBe('Guest\'s lantern')
  })

  test('let an admin let people in, remove them, and let them back in', async () => {
    const { db, ana, marko, guest, as, list, join } = await server()
    join(ana, { key: K })
    join(marko, { key: OTHER })
    expect(await as('PUT', url(P, marko.id), { status: 'member' })).toEqual(OK)
    expect(memberRow(db, marko.id)).toMatchObject({ status: 'member', let_in: 1 })
    expect(projectRow(db)!.key_hash).toBe(hashToken(K))
    // A report keeps what the admin decided.
    expect(join(marko, { key: OTHER })).toBe('member')
    expect(memberRow(db, marko.id)!.let_in).toBe(1)
    expect(await as('PUT', url(P, marko.id), { status: 'removed' })).toEqual(OK)
    expect(memberRow(db, marko.id)).toMatchObject({ status: 'removed', let_in: 0 })
    expect(join(marko, { key: K })).toBe('removed')
    expect(await as('PUT', url(P, marko.id), { status: 'member' })).toEqual(OK)
    expect(join(marko, { key: K })).toBe('member')

    // Guest never reported it.
    expect(await as('PUT', url(P, guest.id), { status: 'member' })).toEqual(OK)
    expect(await list(guest)).toEqual([{ id: P, name: 'Orchard', status: 'member', servers: [] }])
    expect(join(guest, { key: OTHER })).toBe('member')
  })

  test('show nothing any more to who was added, never reported, and was removed', async () => {
    const { ana, guest, as, list, join } = await server()
    join(ana, { key: K })
    await as('PUT', url(P, guest.id), { status: 'member' })
    await as('PUT', url(P, guest.id), { status: 'removed' })
    expect(await list(guest)).toEqual([])
    expect(join(guest, { key: K, name: 'Guest\'s name' })).toBe('removed')
    expect(await list(guest)).toEqual([{ id: P, name: 'Guest\'s name', status: 'removed', servers: [] }])
  })

  test('refuse a status that is not one, and people who are not there', async () => {
    const { ana, marko, as, join, status } = await server()
    join(ana, { key: K })
    expect(await as('PUT', url(P, ana.id), { status: 'pending' }))
      .toEqual([400, { error: 'The status is not valid', field: 'status' }])
    expect(await as('PUT', url(P, 'nobody'), { status: 'member' })).toEqual([404, { error: 'This person is not there' }])
    expect(await as('PUT', url(P, marko.id), { status: 'removed' }))
      .toEqual([404, { error: 'This person is not in this project' }])
    expect(status(marko)).toBeUndefined()
  })

  test('accept the key of who waits, which lets in all who wait with the same', async () => {
    const { db, ana, marko, guest, as, join, status } = await server()
    const other = { id: addPerson(db, 'Other') }
    join(ana, { key: K })
    join(marko, { key: OTHER })
    join(guest, { key: OTHER })
    join(other, { key: 'wbp_third', approval: 'admin' }) // what is said with another key does not count
    expect(await as('PATCH', url(P), { acceptKeyOf: marko.id })).toEqual(OK)
    expect(projectRow(db)).toMatchObject({ key_hash: hashToken(OTHER), approval: null })
    expect([ana, marko, guest, other].map(status)).toEqual(['member', 'member', 'member', 'pending'])
    expect([ana, marko, guest].map(who => memberRow(db, who.id)!.let_in)).toEqual([0, 1, 0])
  })

  test('accept the new key of a member', async () => {
    const { db, ana, marko, guest, as, join, status } = await server()
    join(ana, { key: K })
    join(marko, { key: OTHER })
    join(ana, { key: OTHER })
    expect(await as('PATCH', url(P), { acceptKeyOf: ana.id })).toEqual(OK)
    expect(projectRow(db)!.key_hash).toBe(hashToken(OTHER))
    expect(memberRow(db, ana.id)).toMatchObject({ status: 'member', let_in: 1 })
    expect(status(marko)).toBe('member')
    expect(join(guest, { key: OTHER })).toBe('member')
  })

  test('accept the key of one person only where joining needs the admin', async () => {
    const { ana, marko, guest, admin, as, join, status } = await server()
    join(admin, { key: K, approval: 'admin' })
    for (const who of [ana, marko, guest]) join(who, { key: OTHER, approval: 'admin' })
    await as('PUT', url(P, guest.id), { status: 'removed' })
    expect(await as('PATCH', url(P), { acceptKeyOf: ana.id })).toEqual(OK)
    expect([ana, marko, guest].map(status)).toEqual(['member', 'pending', 'removed'])
    // With both in one request, the approval is what it will be.
    expect(await as('PATCH', url(P), { approval: null, acceptKeyOf: ana.id })).toEqual(OK)
    expect([ana, marko, guest].map(status)).toEqual(['member', 'member', 'removed'])
  })

  test.each(['who is accepted', 'who waits', 'who was removed', 'a member'])(
    'accept the key of one person only, and let the others wait, where %s said with it that joining needs the admin',
    async (who) => {
      const { db, admin, ana, marko, guest, as, join, status } = await server()
      const letIn = { id: addPerson(db, 'LetIn') }
      const eve = { id: addPerson(db, 'Eve') }
      const says = (name: string) => ({ key: OTHER, ...(name === who && { approval: 'admin' as const }) })
      for (const person of [ana, eve, admin]) join(person, { key: K })
      await as('PUT', url(P, letIn.id), { status: 'member' })
      join(ana, says('a member'))
      join(marko, says('who is accepted'))
      join(guest, says('who waits'))
      await as('PUT', url(P, eve.id), { status: 'removed' })
      join(eve, says('who was removed'))
      expect(projectRow(db)!.approval).toBeNull()

      expect(await as('PATCH', url(P), { acceptKeyOf: marko.id })).toEqual(OK)
      expect(projectRow(db)).toMatchObject({ key_hash: hashToken(OTHER), approval: 'admin' })
      expect([marko, ana, guest, eve, admin, letIn].map(status))
        .toEqual(['member', 'pending', 'pending', 'removed', 'member', 'member'])
      expect(memberRow(db, marko.id)!.let_in).toBe(1)
    })

  test('refuse to accept a key that is not there, and then change nothing', async () => {
    const { db, ana, marko, guest, as, join, status } = await server()
    join(ana, { key: K })
    join(marko)
    const accept = (acceptKeyOf: string) => as('PATCH', url(P), { approval: 'admin', acceptKeyOf })
    expect(await accept(marko.id)).toEqual([409, { error: 'This person has reported no key' }])
    expect(await accept(guest.id)).toEqual([404, { error: 'This person is not in this project' }])
    join(marko, { key: OTHER })
    await as('PUT', url(P, marko.id), { status: 'removed' })
    expect(await accept(marko.id)).toEqual([409, { error: 'This person was removed. Let them back in first' }])
    expect(status(marko)).toBe('removed')
    expect(projectRow(db)).toMatchObject({ key_hash: hashToken(K), approval: null })
  })

  test('let an admin decide whether joining needs one, whatever the reports say', async () => {
    const { admin, ana, marko, guest, as, list, join } = await server()
    join(ana, { key: K })
    expect(await as('PATCH', url(P), { approval: 'admin' })).toEqual(OK)
    expect((await list(admin))[0].approval).toBe('admin')
    expect(join(ana, { key: K })).toBe('member')
    expect(join(marko, { key: K })).toBe('pending')
    expect(await as('PATCH', url(P), { approval: null })).toEqual(OK)
    expect((await list(admin))[0].approval).toBeNull()
    expect(join(marko, { key: K, approval: 'admin' })).toBe('member')
    expect(join(guest, { key: OTHER, approval: 'admin' })).toBe('pending')
    expect((await as('PATCH', url(P), { approval: 'off' }))[0]).toBe(400)
  })

  test('let an admin forget a project, of which only a stone stays', async () => {
    const { db, admin, ana, marko, guest, as, list, join, status } = await server()
    join(ana, { key: K, servers: ['https://ana.example.com'] })
    join(marko, { key: OTHER, name: 'Marko\'s name' })
    join(guest, { key: K, approval: undefined, name: 'Guest\'s name', servers: ['https://guest.example.com'] })
    await as('PUT', url(P, guest.id), { status: 'removed' })
    const put = db.prepare(`INSERT INTO session (id, person, reporter, project, state, since, started, body_json)
      VALUES (?, ?, 'r1', ?, 'working', 0, 0, '{}')`)
    for (const [id, who, project] of [['a', ana, P], ['b', marko, P], ['c', guest, P], ['d', ana, 'LAMP']] as const)
      put.run(id, who.id, project)
    expect(await as('DELETE', url(P))).toEqual(OK)
    expect(db.prepare('SELECT id, project FROM session ORDER BY id').all().map(r => [r.id, r.project]))
      .toEqual([['a', null], ['b', null], ['c', null], ['d', 'LAMP']])
    expect(projectRow(db)).toMatchObject({ name: null, key_hash: null, approval: 'admin' })
    expect(db.prepare('SELECT * FROM member').all().map(r => ({ ...r }))).toEqual([{
      project: P, person: guest.id, status: 'removed', key_hash: null, name: null, servers: null, let_in: 0, says_approval: 0,
    }])

    // It is in nobody's list, and there is nothing to be done with it.
    for (const who of [admin, ana, marko, guest]) expect(await list(who)).toEqual([])
    const GONE = [404, { error: 'This project is not there' }]
    expect(await as('DELETE', url(P))).toEqual(GONE)
    expect(await as('PATCH', url(P), { approval: null })).toEqual(GONE)
    expect(await as('PUT', url(P, guest.id), { status: 'member' })).toEqual(GONE)

    // Until somebody reports it: with the key that it had they wait, and who was removed stays so.
    expect(join(guest, { key: K, name: 'Guest\'s name' })).toBe('removed')
    expect(join(marko, { key: K, name: 'Marko\'s name' })).toBe('pending')
    expect(join(ana, { key: K, name: 'Orchard' })).toBe('pending')
    expect(await list(marko)).toEqual([{ id: P, name: 'Marko\'s name', status: 'pending', servers: [] }])
    expect(await list(guest)).toEqual([{ id: P, name: 'Guest\'s name', status: 'removed', servers: [] }])
    expect(await list(admin)).toMatchObject([{ id: P, name: 'Marko\'s name', approval: 'admin', status: null }])
    expect(await as('PATCH', url(P), { acceptKeyOf: ana.id })).toEqual(OK)
    expect(projectRow(db)).toMatchObject({ name: 'Orchard', key_hash: hashToken(K), approval: 'admin' })
    expect([ana, marko, guest].map(status)).toEqual(['member', 'pending', 'removed'])
  })

  test('show an admin a forgotten project that only somebody who was removed reports', async () => {
    const { admin, ana, as, list, join } = await server()
    join(ana, { key: K })
    await as('PUT', url(P, ana.id), { status: 'removed' })
    await as('DELETE', url(P))
    expect(await list(admin)).toEqual([])
    join(ana, { key: K, name: 'Ana\'s name' })
    expect(await list(admin)).toMatchObject([{ id: P, name: 'Ana\'s name', people: [{ status: 'removed' }] }])
    // So they can be let back in.
    expect(await as('PUT', url(P, ana.id), { status: 'member' })).toEqual(OK)
    expect(await list(ana)).toMatchObject([{ id: P, name: 'Ana\'s name', status: 'member' }])
  })

  test('let an admin who reports a forgotten project be a member', async () => {
    const { db, admin, ana, as, join } = await server()
    join(ana, { key: K })
    await as('DELETE', url(P))
    expect(join(admin, { key: K })).toBe('member')
    expect(projectRow(db)).toMatchObject({ name: 'Orchard', key_hash: null, approval: 'admin' })
    expect(join(ana, { key: K })).toBe('pending')
  })

  test('answer an admin alike for a project that is not there and for a private one', async () => {
    const { db, admin, ana, as, join } = await server()
    for (const who of [ana, admin]) join(who, { id: X, name: 'garden-notes' })
    for (const id of ['unknown', X]) {
      for (const [method, to, body] of [
        ['PUT', url(id, ana.id), { status: 'member' }], ['PUT', url(id, ana.id), { status: 'removed' }],
        ['PATCH', url(id), { approval: 'admin' }], ['PATCH', url(id), { acceptKeyOf: ana.id }], ['PATCH', url(id), {}],
        ['DELETE', url(id), undefined],
      ] as const) expect(await as(method, to, body), `${method} ${to}`).toEqual([404, { error: 'This project is not there' }])
    }
    expect(count(db, 'private_project')).toBe(2)
  })

  test('are for people who are signed in, and the changes for admins', async () => {
    const { db, ana, marko, send, join, status } = await server()
    join(ana, { key: K })
    join(marko, { key: OTHER })
    expect((await send('', 'GET', LIST))[0]).toBe(401)
    for (const id of [P, 'unknown']) {
      for (const [method, to, body] of [
        ['PUT', url(id, marko.id), { status: 'member' }], ['PATCH', url(id), { acceptKeyOf: marko.id }],
        ['DELETE', url(id), undefined],
      ] as const) {
        expect(await send('', method, to, body)).toEqual([401, { error: 'Sign in first' }])
        expect(await send(ana.cookie, method, to, body)).toEqual([403, { error: 'Only an admin may do this' }])
      }
    }
    expect(status(marko)).toBe('pending')
    expect(projectRow(db)!.key_hash).toBe(hashToken(K))
  })

  test('let who loses the role of admin stay only where the key or an admin let them in', async () => {
    const { app, db, admin, ana, marko, guest, as, list, join } = await server()
    for (const who of [marko, guest]) db.prepare('UPDATE person SET admin = 1 WHERE id = ?').run(who.id)
    const says = { approval: 'admin' } as const
    // What Ana reports first, what the two admins report, and what Marko is without the role.
    const projects: Record<string, [Partial<Ref>, Partial<Ref>, string]> = {
      fits: [{ key: K }, { key: K }, 'member'],
      wrong: [{ key: K }, { key: OTHER }, 'pending'],
      none: [{ key: K }, {}, 'pending'],
      'none-on-either-side': [{}, {}, 'pending'],
      approval: [{ key: K, ...says }, { key: K, ...says }, 'pending'],
      'let-in': [{ key: K, ...says }, { key: OTHER }, 'member'],
      removed: [{ key: K }, { key: OTHER }, 'removed'],
    }
    const ids = Object.keys(projects)
    for (const id of ids) {
      const [first, second] = projects[id]!
      join(ana, { id, ...first })
      await as('PUT', url(id, ana.id), { status: 'member' })
      for (const who of [marko, guest]) expect(join(who, { id, ...second, name: `${id} of an admin` })).toBe('member')
    }
    await as('PUT', url('let-in', marko.id), { status: 'member' })
    await as('PUT', url('removed', marko.id), { status: 'removed' })
    const statuses = (who: { id: string }) => ids.map(id => memberRow(db, who.id, id)!.status)
    const before = [ana, guest].map(statuses)

    expect(await as('PATCH', `/api/v1/people/${marko.id}`, { admin: false })).toEqual(OK)
    expect(statuses(marko)).toEqual(ids.map(id => projects[id]![2]))
    expect([ana, guest].map(statuses)).toEqual(before)
    for (const id of ids) {
      const sees = projects[id]![2] === 'member' ? 'work' : 'none'
      expect(maySee(db, marko.id, { person: ana.id, project: id }), id).toBe(sees)
      expect(maySee(db, ana.id, { person: marko.id, project: id }), id).toBe(sees)
      expect(maySee(db, admin.id, { person: marko.id, project: id }), id).toBe(sees)
    }
    // Their next report changes nothing about it.
    for (const id of ids) expect(join(marko, { id, ...projects[id]![1], name: `${id} of Marko` })).toBe(projects[id]![2])
    expect((await list(marko)).find((p: ListedProject) => p.id === 'wrong'))
      .toEqual({ id: 'wrong', name: 'wrong of Marko', status: 'pending', servers: [] })
  })

  test('take the name away that only the former admin had reported', async () => {
    const { db, ana, marko, as, join } = await server()
    db.prepare('UPDATE person SET admin = 1 WHERE id = ?').run(marko.id)
    join(ana, { key: K })
    join(marko, { key: OTHER, name: 'Marko\'s name' })
    expect(projectRow(db)!.name).toBe('Marko\'s name')
    // Who gets the role that they have loses nothing.
    await as('PATCH', `/api/v1/people/${marko.id}`, { admin: true })
    expect(memberRow(db, marko.id)!.status).toBe('member')
    await as('PATCH', `/api/v1/people/${marko.id}`, { admin: false })
    expect(projectRow(db)!.name).toBe('Orchard')
  })

  test('take every id that the contract allows', async () => {
    const { db, ana, as, join } = await server()
    const id = `a/b?c%2F#${'x'.repeat(291)}`
    join(ana, { id, key: K })
    expect(await as('PATCH', url(id), { approval: 'admin' })).toEqual(OK)
    expect(projectRow(db, id)!.approval).toBe('admin')
    expect(await as('DELETE', url(id))).toEqual(OK)
    expect(projectRow(db, id)).toMatchObject({ name: null, key_hash: null })
  })
})

describe('stories, through the reports and the routes', () => {
  type Name = 'Ana' | 'Marko' | 'Eve' | 'Admin'
  const K1 = 'wbp_one'
  const K2 = 'wbp_two'

  async function story() {
    const { app, db } = await startApp({ now: () => t0 })
    const who = {
      Ana: signedIn(app, 'Ana'), Marko: signedIn(app, 'Marko'), Eve: signedIn(app, 'Eve'),
      Admin: signedIn(app, { name: 'Admin', admin: true }),
    }
    const names = Object.keys(who) as Name[]
    const nameOf = (id: unknown) => names.find(name => who[name].id === id)
    const keys = Object.fromEntries(names.map(name => [name, createKey(db, who[name].id, 'workstation', t0).key]))
    let seq = 0

    // One report with one session of the project. Returns the person's status.
    const reports = async (name: Name, key: string, word?: 'says approval') => {
      const payload: Report = {
        v: 1, reporter: { id: '4c1a8f3e-92d7-4b05-bc6e-27a0f5d1983b', seq: ++seq, version: '0.1.0', scope: 'work' },
        projects: [ref({ name: `${name}'s name`, key, ...(word && { approval: 'admin' }) })],
        sessions: [{ id: 'a', kind: 'interactive', state: 'working', since: at, startedAt: at, summary: 'notes', project: P }],
        ended: [],
      }
      const res = await app.inject({
        method: 'POST', url: '/api/v1/report', payload, headers: { authorization: `Bearer ${keys[name]}` },
      })
      expect(res.statusCode).toBe(200)
      return res.json().projects[0].status
    }
    const as = async (name: Name, method: 'GET' | 'PUT' | 'PATCH' | 'DELETE', path = '', payload?: object) => {
      const res = await app.inject({
        method, url: `/api/v1/projects${path}`, payload, headers: { cookie: who[name].cookie },
      })
      expect(res.statusCode).toBe(200)
      return res.json()
    }
    const admin = {
      put: (name: Name, status: string) => as('Admin', 'PUT', `/${P}/people/${who[name].id}`, { status }),
      accept: (name: Name) => as('Admin', 'PATCH', `/${P}`, { acceptKeyOf: who[name].id }),
      forget: () => as('Admin', 'DELETE', `/${P}`),
      // Who is in the project, and how: 'Ana member'.
      people: async () => (await as('Admin', 'GET')).flatMap((p: ListedProject) => p.people!.map(x => `${x.name} ${x.status}`)),
    }
    // Who sees whose session, as the sessions are now: 'Ana > Marko'.
    const sight = () => db.prepare('SELECT person, project FROM session').all()
      .flatMap(row => names
        .filter(name => maySee(db, who[name].id, row as { person: string; project: string | null }) === 'work')
        .map(name => `${name} > ${nameOf(row.person)}`)).sort()
    const listOf = (name: Name) => as(name, 'GET')
    return { reports, admin, sight, listOf }
  }
  const eveOnly = (status: string) => [{ id: P, name: 'Eve\'s name', status, servers: [] }]

  test('an outsider reads a public key, and reports first without the word', async () => {
    const { reports, admin, sight, listOf } = await story()
    expect(await reports('Eve', K)).toBe('member')
    expect(sight()).toEqual(['Admin > Eve'])
    expect(await reports('Ana', K, 'says approval')).toBe('pending')
    expect(sight()).toEqual([])
    expect(await admin.people()).toEqual(['Ana pending', 'Eve pending'])
    expect(await reports('Eve', K)).toBe('pending')
    expect(sight()).toEqual([])
    await admin.put('Ana', 'member')
    expect(sight()).toEqual(['Admin > Ana'])
    expect(await reports('Ana', K, 'says approval')).toBe('member')
    expect(await reports('Eve', K)).toBe('pending')
    expect(sight()).toEqual(['Admin > Ana'])
    expect(await listOf('Eve')).toEqual(eveOnly('pending'))
    expect(await listOf('Ana')).toEqual([{ id: P, name: 'Ana\'s name', status: 'member', servers: [] }])
  })

  test('a repository turns public with a new key', async () => {
    const { reports, admin, sight, listOf } = await story()
    expect(await reports('Ana', K1)).toBe('member')
    expect(await reports('Marko', K2, 'says approval')).toBe('pending')
    expect(await reports('Eve', K2, 'says approval')).toBe('pending')
    expect(sight()).toEqual(['Admin > Ana'])
    await admin.accept('Marko')
    expect(await admin.people()).toEqual(['Ana pending', 'Eve pending', 'Marko member'])
    expect(sight()).toEqual(['Admin > Marko'])
    expect(await reports('Eve', K2)).toBe('pending')
    expect(await reports('Ana', K2, 'says approval')).toBe('pending')
    expect(await reports('Marko', K2, 'says approval')).toBe('member')
    expect(sight()).toEqual(['Admin > Marko'])
    await admin.put('Ana', 'member')
    expect(sight()).toEqual(['Admin > Ana', 'Admin > Marko', 'Ana > Marko', 'Marko > Ana'])
    expect(await listOf('Eve')).toEqual(eveOnly('pending'))
  })

  test('somebody who was removed reports the project after it was forgotten', async () => {
    const { reports, admin, sight, listOf } = await story()
    await reports('Ana', K)
    expect(await reports('Eve', K)).toBe('member')
    expect(sight()).toEqual(['Admin > Ana', 'Admin > Eve', 'Ana > Eve', 'Eve > Ana'])
    await admin.put('Eve', 'removed')
    expect(sight()).toEqual(['Admin > Ana'])
    await admin.forget()
    expect(sight()).toEqual([])
    expect(await reports('Eve', K)).toBe('removed')
    expect(sight()).toEqual([])
    expect(await reports('Ana', K)).toBe('pending')
    expect(sight()).toEqual([])
    await admin.put('Ana', 'member')
    expect(sight()).toEqual(['Admin > Ana'])
    expect(await reports('Eve', K)).toBe('removed')
    expect(sight()).toEqual(['Admin > Ana'])
    expect(await listOf('Eve')).toEqual(eveOnly('removed'))
  })

  test('a private repository, where nobody says the word, asks no admin', async () => {
    const { reports, admin, sight } = await story()
    const both = ['Admin > Ana', 'Admin > Marko', 'Ana > Marko', 'Marko > Ana']
    expect(await reports('Ana', K1)).toBe('member')
    expect(await reports('Marko', K1)).toBe('member')
    expect(sight()).toEqual(both)
    expect(await reports('Ana', K2)).toBe('member')
    expect(sight()).toEqual(both)
    expect(await reports('Marko', K2)).toBe('member')
    expect(sight()).toEqual(both)
    expect(await admin.people()).toEqual(['Ana member', 'Marko member'])
  })
})
