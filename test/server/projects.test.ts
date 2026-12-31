import { describe, expect, test } from 'vitest'
import type { Report, ReportedSession } from '../../contract/report.ts'
import type { Db } from '../../server/db.ts'
import { applyReport } from '../../server/intake.ts'
import { resolveProject } from '../../server/projects.ts'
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
  test('exists from its first report, and who reports it is a member', () => {
    const { db, ana, join } = setUp()
    expect(join(ana, { key: K })).toBe('member')
    expect(projectRow(db)).toMatchObject({ name: 'Orchard', key_hash: hashToken(K), approval: null, created: t0 })
    expect(memberRow(db, ana)).toMatchObject({ status: 'member', key_hash: hashToken(K), name: 'Orchard' })
  })

  test('with approval waits for an admin', () => {
    const { db, admin, ana, join } = setUp()
    expect(join(ana, { key: K, approval: 'admin' })).toBe('pending')
    expect(projectRow(db)).toMatchObject({ key_hash: hashToken(K), approval: 'admin' })
    expect(memberRow(db, ana)).toMatchObject({ status: 'pending' })
    expect(join(admin, { key: K, approval: 'admin' })).toBe('member')
  })

  test('with approval takes in an admin who reports it', () => {
    const { db, admin, ana, join } = setUp()
    expect(join(admin, { key: K, approval: 'admin' })).toBe('member')
    expect(projectRow(db)).toMatchObject({ approval: 'admin' })
    expect(join(ana, { key: K, approval: 'admin' })).toBe('pending')
  })

  test('without a key lets nobody else in, with a key or without', () => {
    const { db, admin, ana, marko, join } = setUp()
    expect(join(ana)).toBe('member')
    expect(projectRow(db)!.key_hash).toBeNull()
    expect(join(marko)).toBe('pending')
    expect(join(marko, { key: K })).toBe('pending')
    expect(join(admin, { key: K })).toBe('pending')
    expect(join(ana)).toBe('member')
    expect(projectRow(db)!.key_hash).toBeNull()
  })
})

describe('a project that is known', () => {
  test('takes in who has its key', () => {
    const { ana, marko, join } = setUp()
    join(ana, { key: K })
    expect(join(marko, { key: K })).toBe('member')
  })

  test.each([[OTHER, hashToken(OTHER)], [undefined, null]])('lets who reports the key %s wait', (key, hash) => {
    const { db, admin, ana, marko, join } = setUp()
    join(ana, { key: K })
    // An admin too: the wrong key can mean that it is another repository.
    for (const person of [marko, admin]) {
      expect(join(person, { key })).toBe('pending')
      expect(memberRow(db, person)).toMatchObject({ status: 'pending', key_hash: hash })
    }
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

  test('does not take back who was removed', () => {
    const { db, ana, marko, join } = setUp()
    join(ana, { key: K })
    join(marko, { key: K })
    setStatus(db, marko, 'removed')
    expect(join(marko, { key: K })).toBe('removed')
    expect(memberRow(db, marko)!.status).toBe('removed')
  })

  test('gets no approval by a report, not even an admin\'s', () => {
    const { db, admin, ana, join } = setUp()
    join(ana, { key: K })
    join(ana, { key: K, approval: 'admin' })
    join(admin, { key: K, approval: 'admin' })
    expect(projectRow(db)!.approval).toBeNull()
    expect(memberRow(db, ana)!.status).toBe('member')
  })

  test('lets who reports that joining needs the admin wait, and does not change', () => {
    const { db, ana, marko, join } = setUp()
    join(ana, { key: K })
    expect(join(marko, { key: K, approval: 'admin' })).toBe('pending')
    expect(projectRow(db)!.approval).toBeNull()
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
    const { app, admin, ana, marko, guest, list, join } = await server()
    join(ana, { key: K, servers: ['https://ana.example.com'] })
    join(marko, { key: OTHER, name: 'Marko\'s name' })
    join(guest, { id: 'LAMP', name: 'Lantern', approval: 'admin' })
    join(guest, { id: X, name: 'guest-notes' })
    join(admin, { id: X, name: 'admin-notes' })
    expect(await list(admin)).toEqual([
      { id: X, name: 'admin-notes', status: 'member', servers: [] },
      { id: 'LAMP', name: 'Lantern', status: null, servers: [], approval: 'admin',
        people: [{ id: guest.id, name: 'Guest', status: 'pending', keyMatches: false }] },
      { id: P, name: 'Orchard', status: null, servers: [], approval: null,
        people: [
          { id: ana.id, name: 'Ana', status: 'member', keyMatches: true },
          { id: marko.id, name: 'Marko', status: 'pending', keyMatches: false },
        ] },
    ])
    const { body } = await app.inject({ url: LIST, headers: { cookie: admin.cookie } })
    for (const secret of [K, OTHER, hashToken(K), hashToken(OTHER), 'ana.example.com', 'guest-notes', 'Marko\'s name'])
      expect(body).not.toContain(secret)
  })

  test('let an admin who waits see the project, with the status that is theirs', async () => {
    const { admin, ana, list, join } = await server()
    join(ana, { key: K, name: 'Orchard' })
    join(admin, { key: OTHER, name: 'Admin\'s name', servers: ['https://admin.example.com'] })
    expect(await list(admin)).toMatchObject([
      { id: P, name: 'Orchard', status: 'pending', servers: ['https://admin.example.com'], approval: null },
    ])
  })

  test('let an admin let people in, remove them, and let them back in', async () => {
    const { db, ana, marko, guest, as, list, join, status } = await server()
    join(ana, { key: K })
    join(marko, { key: OTHER })
    expect(await as('PUT', url(P, marko.id), { status: 'member' })).toEqual(OK)
    expect(status(marko)).toBe('member')
    expect(projectRow(db)!.key_hash).toBe(hashToken(K))
    expect(await as('PUT', url(P, marko.id), { status: 'removed' })).toEqual(OK)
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
    const { db, ana, marko, guest, admin, as, join, status } = await server()
    join(ana, { key: K })
    join(marko, { key: OTHER })
    join(guest, { key: OTHER })
    join(admin, { key: 'wbp_third' })
    expect(await as('PATCH', url(P), { acceptKeyOf: marko.id })).toEqual(OK)
    expect(projectRow(db)).toMatchObject({ key_hash: hashToken(OTHER), approval: null })
    expect([ana, marko, guest, admin].map(status)).toEqual(['member', 'member', 'member', 'pending'])
  })

  test('accept the new key of a member', async () => {
    const { db, ana, marko, guest, as, join, status } = await server()
    join(ana, { key: K })
    join(marko, { key: OTHER })
    join(ana, { key: OTHER })
    expect(await as('PATCH', url(P), { acceptKeyOf: ana.id })).toEqual(OK)
    expect(projectRow(db)!.key_hash).toBe(hashToken(OTHER))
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

  test('let an admin forget a project: its sessions have none, and the next report starts it anew', async () => {
    const { db, ana, marko, as, join, status } = await server()
    join(ana, { key: K })
    join(marko, { key: OTHER })
    const put = db.prepare(`INSERT INTO session (id, person, reporter, project, state, since, started, body_json)
      VALUES (?, ?, 'r1', ?, 'working', 0, 0, '{}')`)
    put.run('a', ana.id, P)
    put.run('b', marko.id, P)
    put.run('c', ana.id, 'LAMP')
    expect(await as('DELETE', url(P))).toEqual(OK)
    expect(db.prepare('SELECT id, project FROM session ORDER BY id').all().map(r => [r.id, r.project]))
      .toEqual([['a', null], ['b', null], ['c', 'LAMP']])
    expect([count(db, 'project'), count(db, 'member')]).toEqual([0, 0])
    expect(join(marko, { key: OTHER })).toBe('member')
    expect(status(ana)).toBeUndefined()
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

  test('take every id that the contract allows', async () => {
    const { db, ana, as, join } = await server()
    const id = `a/b?c%2F#${'x'.repeat(291)}`
    join(ana, { id, key: K })
    expect(await as('PATCH', url(id), { approval: 'admin' })).toEqual(OK)
    expect(projectRow(db, id)!.approval).toBe('admin')
    expect(await as('DELETE', url(id))).toEqual(OK)
    expect(count(db, 'project')).toBe(0)
  })
})
