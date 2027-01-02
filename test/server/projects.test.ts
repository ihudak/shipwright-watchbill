import { describe, expect, test, vi } from 'vitest'
import type { Report, ReportedSession } from '../../contract/report.ts'
import { maySee } from '../../server/access.ts'
import type { Db } from '../../server/db.ts'
import { applyReport } from '../../server/intake.ts'
import { createKey } from '../../server/keys.ts'
import { forgetProject, type ListedProject, listProjects, type Outcome, resolveProject, setStatus } from '../../server/projects.ts'
import { hashToken } from '../../server/secrets.ts'
import { addPerson, everyRow, memoryDb, signedIn, startApp } from '../helpers.ts'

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
const statusOf = (db: Db, person: string, id = P) =>
  db.prepare('SELECT status FROM membership WHERE project = ? AND person = ?').get(id, person)?.status
const setFacts = (db: Db, person: string, { removed = 0, letIn = 0 }) =>
  db.prepare('UPDATE member SET removed = ?, let_in = ? WHERE person = ?').run(removed, letIn, person)

function setUp() {
  const db = memoryDb()
  const admin = addPerson(db, 'Admin')
  db.prepare('UPDATE person SET admin = 1 WHERE id = ?').run(admin)
  const join = (person: string, more: Partial<Ref> = {}) => resolveProject(db, person, ref(more), t0)
  // The project's name, as an admin is told it.
  const name = () => listProjects(db, admin).find(p => p.id === P)!.name
  return { db, admin, ana: addPerson(db, 'Ana'), marko: addPerson(db, 'Marko'), join, name }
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
      key_hash: hash, proved: hash, name: 'Orchard', removed: 0, let_in: 0, says_approval: 'approval' in more ? 1 : 0,
    })
    expect(join(admin, { ...more, id: 'LAMP' })).toBe('member')
    expect(projectRow(db, 'LAMP')).toMatchObject({ key_hash: hash, approval })
    expect(memberRow(db, admin, 'LAMP')).toMatchObject({ let_in: 0 })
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
    for (const person of [marko, admin])
      expect(memberRow(db, person)).toMatchObject({ key_hash: hash, proved: null, let_in: 0 })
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
    expect(memberRow(db, marko)).toMatchObject({ key_hash: key ? hashToken(key) : null, proved: hashToken(K) })
    expect(projectRow(db)!.key_hash).toBe(hashToken(K))
  })

  test('does not take back who was removed, not even an admin, and remembers only what they report', () => {
    const { db, admin, ana, marko, join } = setUp()
    for (const person of [ana, marko, admin]) join(person, { key: K })
    const before = projectRow(db)
    for (const person of [marko, admin]) {
      db.prepare('UPDATE member SET removed = 1, proved = NULL WHERE person = ?').run(person)
      expect(join(person, { key: K, approval: 'admin', name: 'Another', servers: ['https://new.example.com'] })).toBe('removed')
      expect(memberRow(db, person)).toMatchObject({
        removed: 1, let_in: 0, key_hash: hashToken(K), proved: null, says_approval: 1, name: 'Another',
        servers: '["https://new.example.com"]',
      })
    }
    expect(projectRow(db)).toEqual(before)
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

describe('the name of a project', () => {
  test('is the one that somebody who is in reported last', () => {
    const { db, ana, marko, join, name } = setUp()
    join(ana, { key: K, name: 'Orchard' })
    join(marko, { key: OTHER, name: 'Marko\'s name' }) // waits
    expect(name()).toBe('Orchard')
    setFacts(db, marko, { removed: 1 })
    join(marko, { key: K, name: 'Another' })
    expect(name()).toBe('Orchard')
    join(ana, { key: K, name: 'Old Orchard' })
    expect(name()).toBe('Old Orchard')
    setFacts(db, marko, { letIn: 1 })
    join(marko, { key: K, name: 'Another' })
    expect(name()).toBe('Another')
  })

  test('is none as long as nobody who reported it is in', () => {
    const { ana, join, name } = setUp()
    join(ana)
    expect(name()).toBeNull()
  })

  test('goes with its person, from the project and from the server', () => {
    const { db, ana, marko, join, name } = setUp()
    join(ana, { key: K, name: 'Ana\'s name' })
    join(marko, { key: K, name: 'Marko\'s name' })
    setFacts(db, marko, { removed: 1 })
    expect(name()).toBe('Ana\'s name')
    setFacts(db, marko, {})
    expect(name()).toBe('Marko\'s name')
    db.prepare('DELETE FROM person WHERE id = ?').run(marko)
    expect(name()).toBe('Ana\'s name')
  })
})

describe('the word that joining needs the admin, while no admin has decided', () => {
  function team() {
    const { db, admin, ana, marko, join, name } = setUp()
    const [letIn, removed] = ['LetIn', 'Removed'].map(who => addPerson(db, who)) as [string, string]
    const people = { ana, marko, admin, letIn, removed }
    for (const person of Object.values(people)) join(person, { key: K })
    setFacts(db, letIn, { letIn: 1 })
    setFacts(db, removed, { removed: 1 })
    const statuses = () => Object.values(people).map(person => statusOf(db, person))
    return { db, join, name, people, statuses }
  }
  const BEFORE = ['member', 'member', 'member', 'member', 'removed']
  const AFTER = ['pending', 'pending', 'member', 'member', 'removed']

  test.each([K, OTHER, undefined])('lets all wait whom no admin let in, but admins, when somebody who is in says it with the key %s', (key) => {
    for (const who of ['ana', 'marko', 'admin', 'letIn'] as const) {
      const { db, join, people, statuses } = team()
      expect(join(people[who], { key, approval: 'admin' })).toBe(who === 'admin' || who === 'letIn' ? 'member' : 'pending')
      expect(projectRow(db)!.approval).toBe('admin')
      expect(statuses(), who).toEqual(AFTER)
    }
  })

  test('counts from a new person who has the key, and from no other', () => {
    for (const [key, approval, after] of [[K, 'admin', AFTER], [OTHER, null, BEFORE], [undefined, null, BEFORE]] as const) {
      const { db, join, statuses } = team()
      expect(join(addPerson(db, 'Guest'), { key, approval: 'admin' })).toBe('pending')
      expect(projectRow(db)!.approval).toBe(approval)
      expect(statuses()).toEqual(after)
    }
  })

  test('never counts from who was removed', () => {
    const { db, join, people, statuses } = team()
    for (const key of [K, OTHER, undefined]) expect(join(people.removed, { key, approval: 'admin' })).toBe('removed')
    join(people.ana, { key: K }) // nor when the next one reports
    expect(projectRow(db)!.approval).toBeNull()
    expect(statuses()).toEqual(BEFORE)
  })

  test('stays, also when nobody says it any more', () => {
    const { db, join, people, statuses } = team()
    join(people.ana, { key: K, approval: 'admin' })
    for (const person of Object.values(people)) join(person, { key: K })
    expect(projectRow(db)!.approval).toBe('admin')
    expect(statuses()).toEqual(AFTER)
  })

  test('changes nothing once an admin switched the approval off', () => {
    const { db, join, people, statuses } = team()
    db.prepare("UPDATE project SET approval = 'off'").run()
    expect(join(people.ana, { key: K, approval: 'admin' })).toBe('member')
    expect(projectRow(db)!.approval).toBe('off')
    expect(statuses()).toEqual(BEFORE)
  })

  test('takes the name away that only somebody who now waits had reported', () => {
    const { join, people, name } = team()
    join(people.letIn, { key: K, name: 'Orchard of who was let in' })
    join(people.ana, { key: K, name: 'Ana\'s name' })
    expect(name()).toBe('Ana\'s name')
    join(people.marko, { key: K, approval: 'admin', name: 'Marko\'s name' })
    expect(name()).toBe('Orchard of who was let in')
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
  expect(memberRow(db, ana, 'p0')!.name).toBe('Orchard')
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

  test('keeps its servers when a check says nothing of them', () => {
    const { db, ana, join } = setUp()
    join(ana, { id: X, servers: ['https://ana.example.com'] })
    join(ana, { id: X })
    expect(listProjects(db, ana)).toMatchObject([{ id: X, servers: ['https://ana.example.com'] }])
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

  test.each([['pending', 0], ['removed', 1]])('hands them over also to a project where the person is %s', (status, removed) => {
    const { db, ana, marko, join } = setUp()
    join(ana, { key: K })
    join(marko, { key: OTHER })
    setFacts(db, marko, { removed })
    applyReport(db, marko, report(1, [s('a', X)], [address()], 'r1'), t0)
    expect(applyReport(db, marko, report(1, [], [ref({ key: OTHER, was: X })], 'r2'), t0).projects)
      .toEqual([{ id: P, status }])
    expect(projectOf(db, marko, 'a')).toBe(P)
    expect(known(db, marko)).toEqual([])
  })

  // One machine has fetched the identity, and another has not. They take turns.
  const named = (seq: number, more: Partial<Ref> = {}) => report(seq, [s('a', P)], [ref({ key: K, was: X, ...more })], 'fetched')
  const unnamed = (seq: number, id = 'b') => report(seq, [s(id, X)], [{ ...address(), servers: ['https://old.example.com'] }], 'behind')

  test('stays one project while another machine still reports it under its address', () => {
    const { db, ana } = setUp()
    applyReport(db, ana, unnamed(1), t0)
    expect(listProjects(db, ana)).toMatchObject([{ id: X, name: 'orchard-specs' }])
    applyReport(db, ana, named(1, { servers: ['https://ana.example.com'] }), t0)
    for (let seq = 2; seq < 5; seq++) {
      const [project, member] = [projectRow(db), memberRow(db, ana)]
      // The answer is about the id that the reporter knows.
      expect(applyReport(db, ana, unnamed(seq), t0)).toEqual({ ok: true, projects: [{ id: X, status: 'member' }] })
      expect([projectOf(db, ana, 'a'), projectOf(db, ana, 'b'), known(db, ana)]).toEqual([P, P, []])
      expect(listProjects(db, ana)).toEqual([{ id: P, name: 'Orchard', status: 'member', servers: ['https://ana.example.com'] }])
      // Nor does it change the project, or what this person said of it.
      expect([projectRow(db), memberRow(db, ana)]).toEqual([project, member])
      applyReport(db, ana, named(seq, { servers: ['https://ana.example.com'] }), t0)
      expect([projectOf(db, ana, 'a'), projectOf(db, ana, 'b'), known(db, ana)]).toEqual([P, P, []])
    }
  })

  test.each([['member', K, 0], ['pending', OTHER, 0], ['removed', K, 1]])(
    'also where one machine has a clone of each kind, in whatever order they are reported, for who is %s', (status, key, removed) => {
      const project = ref({ key, was: X })
      for (const projects of [[address(), project], [project, address()]]) {
        const { db, ana, marko, join } = setUp()
        join(ana, { key: K })
        join(marko, { key })
        setFacts(db, marko, { removed })
        const answer = applyReport(db, marko, report(1, [s('a', P), s('b', X)], projects), t0)
        expect(answer.projects).toEqual(projects.map(p => ({ id: p.id, status })))
        expect([projectOf(db, marko, 'a'), projectOf(db, marko, 'b'), known(db, marko)]).toEqual([P, P, []])
      }
    })

  test('for the person alone who said so', () => {
    const { db, ana, marko, join } = setUp()
    join(marko, { key: K }) // who is in the project too
    applyReport(db, ana, named(1), t0)
    applyReport(db, marko, unnamed(1), t0)
    expect([projectOf(db, marko, 'b'), known(db, marko)]).toEqual([X, [{ id: X, name: 'orchard-specs' }]])
    expect(maySee(db, ana, { person: marko, project: projectOf(db, marko, 'b') as string })).toBe('none')
    // And by it nobody gets into a project, or anything of another person's.
    const eve = addPerson(db, 'Eve')
    applyReport(db, ana, unnamed(1), t0)
    applyReport(db, eve, report(1, [s('e', P)], [ref({ key: OTHER, was: X })], 'fetched'), t0)
    applyReport(db, eve, unnamed(1, 'f'), t0)
    expect(statusOf(db, eve)).toBe('pending')
    expect([projectOf(db, ana, 'b'), projectOf(db, marko, 'b'), projectOf(db, eve, 'f')]).toEqual([P, X, P])
    for (const [viewer, owner] of [[eve, ana], [ana, eve]] as const)
      expect(maySee(db, viewer, { person: owner, project: P })).toBe('none')
  })

  test.each([['pending', 0], ['removed', 1]])('and is closed to a person who is %s, by whatever id', (status, removed) => {
    const { db, ana, marko, join } = setUp()
    join(ana, { key: K })
    join(marko, { key: OTHER })
    setFacts(db, marko, { removed })
    applyReport(db, marko, named(1, { key: OTHER }), t0)
    expect(applyReport(db, marko, unnamed(1), t0).projects).toEqual([{ id: X, status }])
    expect([projectOf(db, marko, 'b'), known(db, marko), statusOf(db, marko)]).toEqual([P, [], status])
    expect(maySee(db, ana, { person: marko, project: P })).toBe('none')
    expect(maySee(db, marko, { person: ana, project: P })).toBe('none')
  })

  test('the last word on what it is now counts', () => {
    const { db, ana } = setUp()
    applyReport(db, ana, named(1), t0)
    applyReport(db, ana, unnamed(1), t0)
    applyReport(db, ana, report(2, [s('a', 'NEW')], [{ id: 'NEW', name: 'Orchard anew', key: K, was: X }], 'fetched'), t0)
    applyReport(db, ana, unnamed(2), t0)
    expect([projectOf(db, ana, 'b'), known(db, ana)]).toEqual(['NEW', []])
  })

  test('once the project is forgotten, the address stands alone again, for everybody', () => {
    const { db, admin, ana, marko } = setUp()
    for (const person of [ana, marko]) {
      applyReport(db, person, named(1), t0)
      applyReport(db, person, unnamed(1), t0)
    }
    forgetProject(db, P, true) // a trial changes nothing
    applyReport(db, ana, unnamed(2), t0)
    expect(projectOf(db, ana, 'b')).toBe(P)
    setStatus(db, P, marko, 'removed', { by: admin })
    forgetProject(db, P)
    for (const person of [ana, marko]) {
      expect(applyReport(db, person, unnamed(3), t0).projects).toEqual([{ id: X, status: 'member' }])
      expect([projectOf(db, person, 'b'), known(db, person)]).toEqual([X, [{ id: X, name: 'orchard-specs' }]])
    }
  })

  test('one person is remembered 300 addresses, the last ones', () => {
    const { db, ana, join } = setUp()
    for (let n = 0; n < 302; n++) join(ana, { key: K, was: `addr:${n}` })
    join(ana, { key: K, was: 'addr:301' })
    expect(count(db, 'renamed_project')).toBe(300)
    for (const [id, project] of [['addr:1', 'addr:1'], ['addr:2', P], ['addr:301', P]] as const) {
      applyReport(db, ana, report(1, [s('b', id)], [{ id, name: 'x' }], id), t0)
      expect(projectOf(db, ana, 'b'), id).toBe(project)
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

  test('and so does what it was', () => {
    const { db, ana, marko } = setUp()
    for (const person of [ana, marko]) applyReport(db, person, named(1), t0)
    db.prepare('DELETE FROM person WHERE id = ?').run(ana)
    expect(db.prepare('SELECT person FROM renamed_project').all().map(r => r.person)).toEqual([marko])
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
    const status = (who: { id: string }) => statusOf(db, who.id)
    const name = async (id = P) => (await list(admin)).find((p: ListedProject) => p.id === id)?.name
    return { app, db, admin, ana, marko, guest, send, as, list, join, status, name }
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
    const no = { letIn: false, admin: false, hasKey: false, keyMatches: false, saysApproval: false }
    expect(await list(admin)).toEqual([
      // Nobody who is in has named this one. What it is called is the word of who waits.
      { id: 'LAMP', name: null, status: null, servers: [], approval: 'admin',
        people: [{ ...no, id: guest.id, name: 'Guest', status: 'pending', saysApproval: true, reportedName: 'Lantern' }] },
      { id: X, name: 'admin-notes', status: 'member', servers: [] },
      { id: P, name: 'Orchard', status: null, servers: [], approval: null,
        people: [
          { ...no, id: ana.id, name: 'Ana', status: 'member', hasKey: true, keyMatches: true, reportedName: 'Orchard' },
          { ...no, id: guest.id, name: 'Guest', status: 'member', letIn: true, reportedName: null },
          { ...no, id: marko.id, name: 'Marko', status: 'pending', hasKey: true, reportedName: 'Marko\'s name' },
        ] },
    ])
    // The admin's own row, and the approval as it is stored.
    join(admin, { key: OTHER, name: 'Admin\'s name' })
    await as('PATCH', url(P), { approval: null })
    const listed = (await list(admin)).find((p: ListedProject) => p.id === P)
    expect(listed).toMatchObject({ name: 'Admin\'s name', status: 'member', approval: 'off' })
    expect(listed.people.find((p: { id: string }) => p.id === admin.id)).toEqual(
      { ...no, id: admin.id, name: 'Admin', status: 'member', admin: true, hasKey: true, reportedName: 'Admin\'s name' })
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

  test('tell an admin who was removed the name that they reported, where nobody who is in has one', async () => {
    const { admin, marko, as, join, list } = await server()
    join(marko, { name: 'Marko\'s name' })
    join(admin, { name: 'Admin\'s name' })
    await as('PUT', url(P, admin.id), { status: 'removed' })
    expect(await list(admin)).toMatchObject([{ id: P, name: 'Admin\'s name', status: 'removed' }])
  })

  test('name a project after who is in, whenever that changes', async () => {
    const { db, ana, marko, guest, as, join, name } = await server()
    join(ana, { key: K, name: 'Ana\'s name' })
    join(marko, { key: OTHER, name: 'Marko\'s name' })
    join(guest, { key: OTHER, name: 'Guest\'s name' })
    const other = { id: addPerson(db, 'Other') }
    join(other, { key: K, name: 'The newest name' })
    await as('PUT', url(P, marko.id), { status: 'member', keepKey: true })
    expect(await name()).toBe('The newest name')
    await as('PUT', url(P, other.id), { status: 'removed' })
    expect(await name()).toBe('Marko\'s name')
    // With the new key Ana waits, and Guest is in, who reported it after Marko.
    await as('PATCH', url(P), { acceptKeyOf: marko.id })
    expect(await name()).toBe('Guest\'s name')
    await as('DELETE', `/api/v1/people/${guest.id}`)
    expect(await name()).toBe('Marko\'s name')
    await as('PUT', url(P, marko.id), { status: 'removed' })
    expect(await name()).toBeNull()
  })

  test('let an admin let people in, remove them, and let them back in', async () => {
    const { db, ana, marko, guest, as, list, join, status } = await server()
    join(ana, { key: K })
    join(marko, { key: OTHER })
    expect(await as('PUT', url(P, marko.id), { status: 'member', keepKey: true })).toEqual(OK)
    expect(memberRow(db, marko.id)).toMatchObject({ removed: 0, let_in: 1, proved: null })
    expect(status(marko)).toBe('member')
    expect(projectRow(db)!.key_hash).toBe(hashToken(K))
    // A report keeps what the admin decided.
    expect(join(marko, { key: OTHER })).toBe('member')
    expect(join(marko, { key: K })).toBe('member')
    expect(memberRow(db, marko.id)).toMatchObject({ let_in: 1, proved: hashToken(K) })
    expect(await as('PUT', url(P, marko.id), { status: 'removed' })).toEqual(OK)
    expect(memberRow(db, marko.id)).toMatchObject({ removed: 1, let_in: 0, proved: null })
    expect(join(marko, { key: K })).toBe('removed')
    expect(await as('PUT', url(P, marko.id), { status: 'member' })).toEqual(OK)
    expect(memberRow(db, marko.id)).toMatchObject({ removed: 0, let_in: 1 })
    expect(join(marko, { key: K })).toBe('member')

    // Guest never reported it.
    expect(await as('PUT', url(P, guest.id), { status: 'member' })).toEqual(OK)
    expect(await list(guest)).toEqual([{ id: P, name: 'Orchard', status: 'member', servers: [] }])
    expect(join(guest, { key: OTHER })).toBe('member')
  })

  test('let nobody in with another key than the project\'s, unless the admin says that it may be', async () => {
    const { db, ana, marko, guest, as, join, status } = await server()
    const letIn = (who: { id: string }, more = {}) => as('PUT', url(P, who.id), { status: 'member', ...more })
    const REFUSED = [409, {
      error: 'Their key is not the project\'s. Accept their key, or let them in and keep the project\'s key',
    }]
    join(ana, { key: K })
    join(marko, { key: OTHER })
    for (const more of [{}, { keepKey: false }]) expect(await letIn(marko, more)).toEqual(REFUSED)
    expect(status(marko)).toBe('pending')
    await as('PUT', url(P, marko.id), { status: 'removed' })
    expect(await letIn(marko)).toEqual(REFUSED)
    expect(status(marko)).toBe('removed')
    expect(await letIn(marko, { keepKey: true })).toEqual(OK)
    expect(projectRow(db)!.key_hash).toBe(hashToken(K))
    // Who reported no key has no other one.
    join(guest)
    expect(await letIn(guest)).toEqual(OK)
    // In a project without a key, each key is another one.
    join(guest, { id: 'LAMP' })
    join(ana, { id: 'LAMP', key: K })
    expect(await as('PUT', url('LAMP', ana.id), { status: 'member' })).toEqual(REFUSED)
  })

  test('give an admin who lets themselves in nothing that outlasts the role', async () => {
    const { db, admin, ana, marko, as, send, join } = await server()
    join(ana, { key: K })
    join(admin, { key: OTHER })
    const letIn = () => memberRow(db, admin.id)!.let_in
    expect(await as('PUT', url(P, admin.id), { status: 'member', keepKey: true })).toEqual(OK)
    expect(await as('PATCH', url(P), { approval: 'admin', letIn: [admin.id] })).toEqual(OK)
    expect(await as('PATCH', url(P), { acceptKeyOf: admin.id })).toEqual(OK)
    expect(letIn()).toBe(0)
    // What another admin gave them stays.
    db.prepare('UPDATE person SET admin = 1 WHERE id = ?').run(marko.id)
    expect(await send(marko.cookie, 'PUT', url(P, admin.id), { status: 'member' })).toEqual(OK)
    expect(await as('PUT', url(P, admin.id), { status: 'member' })).toEqual(OK)
    expect(letIn()).toBe(1)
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

  test('accept a new key, with which come in all who have it, and wait all who have not', async () => {
    const { db, admin, ana, marko, guest, as, join, status } = await server()
    const [other, letIn] = ['Other', 'LetIn'].map(name => ({ id: addPerson(db, name) })) as [{ id: string }, { id: string }]
    for (const who of [admin, ana, letIn]) join(who, { key: K })
    await as('PUT', url(P, letIn.id), { status: 'member' })
    join(marko, { key: OTHER })
    join(guest, { key: OTHER })
    join(other, { key: 'wbp_third', approval: 'admin' }) // who waits with another key has no say
    const people = [admin, ana, letIn, marko, guest, other]
    expect(people.map(status)).toEqual(['member', 'member', 'member', 'pending', 'pending', 'pending'])
    expect(await as('PATCH', url(P), { acceptKeyOf: marko.id })).toEqual(OK)
    expect(projectRow(db)).toMatchObject({ key_hash: hashToken(OTHER), approval: null })
    expect(people.map(status)).toEqual(['member', 'pending', 'member', 'member', 'member', 'pending'])
    expect([marko, guest].map(who => memberRow(db, who.id)!.let_in)).toEqual([1, 0])
    expect([ana, marko, guest, other].map(who => memberRow(db, who.id)!.proved))
      .toEqual([hashToken(K), hashToken(OTHER), hashToken(OTHER), null])
    expect(join(ana, { key: K })).toBe('pending')
    expect(join(ana, { key: OTHER })).toBe('member')
  })

  test('accept the new key of a member', async () => {
    const { db, ana, marko, guest, as, join, status } = await server()
    join(ana, { key: K })
    join(marko, { key: K })
    join(ana, { key: OTHER })
    expect([ana, marko].map(status)).toEqual(['member', 'member'])
    expect(await as('PATCH', url(P), { acceptKeyOf: ana.id })).toEqual(OK)
    expect(memberRow(db, ana.id)).toMatchObject({ let_in: 1, proved: hashToken(OTHER) })
    expect([ana, marko].map(status)).toEqual(['member', 'pending'])
    expect(join(guest, { key: OTHER })).toBe('member')
  })

  test('accept the key of one person only where joining needs the admin', async () => {
    const { db, ana, marko, guest, admin, as, join, status } = await server()
    join(admin, { key: K, approval: 'admin' })
    for (const who of [ana, marko, guest]) join(who, { key: OTHER, approval: 'admin' })
    await as('PUT', url(P, guest.id), { status: 'removed' })
    expect(await as('PATCH', url(P), { acceptKeyOf: ana.id })).toEqual(OK)
    expect(projectRow(db)!.approval).toBe('admin')
    expect([ana, marko, guest].map(status)).toEqual(['member', 'pending', 'removed'])
  })

  test.each([[OTHER, null], [K, 'off']])('ask again for the approval that was off, only with a new key: %s', async (key, approval) => {
    const { db, ana, marko, as, join } = await server()
    join(ana, { key: K })
    await as('PATCH', url(P), { approval: null })
    join(marko, { key })
    await as('PATCH', url(P), { acceptKeyOf: marko.id })
    expect(projectRow(db)).toMatchObject({ key_hash: hashToken(key), approval })
  })

  test('let an approval in the same request win over what the key brings', async () => {
    const { db, ana, marko, guest, as, join, status } = await server()
    join(ana, { key: K })
    for (const who of [marko, guest]) join(who, { key: OTHER, approval: 'admin' })
    expect(await as('PATCH', url(P), { approval: null, acceptKeyOf: marko.id })).toEqual(OK)
    expect(projectRow(db)).toMatchObject({ key_hash: hashToken(OTHER), approval: 'off' })
    expect([ana, marko, guest].map(status)).toEqual(['pending', 'member', 'member'])
    // Also where the reports say nothing.
    for (const who of [marko, guest]) join(who, { key: K })
    expect(await as('PATCH', url(P), { approval: 'admin', acceptKeyOf: marko.id })).toEqual(OK)
    expect(projectRow(db)).toMatchObject({ key_hash: hashToken(K), approval: 'admin' })
    expect([ana, marko, guest].map(status)).toEqual(['pending', 'member', 'pending'])
  })

  test.each(['who is accepted', 'who waits', 'who was let in', 'who was removed'])(
    'hear with a new key the word that was said before, but not of who was removed: %s', async (who) => {
      const { db, admin, ana, marko, guest, as, join, status } = await server()
      const [letIn, eve] = ['LetIn', 'Eve'].map(name => ({ id: addPerson(db, name) })) as [{ id: string }, { id: string }]
      const says = (name: string) => ({ key: OTHER, ...(name === who && { approval: 'admin' as const }) })
      for (const person of [ana, eve, admin, letIn]) join(person, { key: K })
      await as('PUT', url(P, letIn.id), { status: 'member' })
      await as('PATCH', url(P), { approval: null }) // so that no word counts until the key is accepted
      join(letIn, says('who was let in'))
      join(marko, says('who is accepted'))
      join(guest, says('who waits'))
      await as('PUT', url(P, eve.id), { status: 'removed' })
      join(eve, says('who was removed'))

      expect(await as('PATCH', url(P), { acceptKeyOf: marko.id })).toEqual(OK)
      const heard = who !== 'who was removed'
      expect(projectRow(db)).toMatchObject({ key_hash: hashToken(OTHER), approval: heard ? 'admin' : null })
      expect([marko, ana, guest, eve, admin, letIn].map(status))
        .toEqual(['member', 'pending', heard ? 'pending' : 'member', 'removed', 'member', 'member'])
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

  test('let an admin ask for the approval, and name who stays in', async () => {
    const { db, ana, marko, guest, admin, as, join, status } = await server()
    for (const who of [ana, marko, admin]) join(who, { key: K })
    join(guest, { key: OTHER })
    const change = (body: object) => as('PATCH', url(P), body)
    const people = [ana, marko, guest, admin]
    expect(await change({ approval: 'admin', letIn: [ana.id, guest.id] })).toEqual(OK)
    expect(projectRow(db)).toMatchObject({ approval: 'admin', key_hash: hashToken(K) })
    expect(people.map(status)).toEqual(['member', 'pending', 'member', 'member'])
    // Who was let in stays so without being named again.
    expect(await change({ approval: 'admin' })).toEqual(OK)
    expect(people.map(status)).toEqual(['member', 'pending', 'member', 'member'])
  })

  test('refuse to name who is not there, or was removed, and names without the approval', async () => {
    const { db, ana, marko, guest, as, join, status } = await server()
    for (const who of [ana, marko]) join(who, { key: K })
    await as('PUT', url(P, marko.id), { status: 'removed' })
    const change = (letIn: string[], more: object = { approval: 'admin' }) => as('PATCH', url(P), { ...more, letIn })
    expect(await change([ana.id, guest.id])).toEqual([404, { error: 'This person is not in this project' }])
    expect(await change([ana.id, marko.id])).toEqual([409, { error: 'This person was removed. Let them back in first' }])
    for (const more of [{}, { approval: null }, { acceptKeyOf: ana.id }])
      expect(await change([ana.id], more)).toEqual([400, { error: 'letIn goes only with approval: admin', field: 'letIn' }])
    expect(projectRow(db)!.approval).toBeNull()
    expect(memberRow(db, ana.id)!.let_in).toBe(0)
    expect(status(marko)).toBe('removed')
  })

  test('let an admin decide whether joining needs one, whatever the reports say', async () => {
    const { admin, ana, marko, guest, as, list, join, status } = await server()
    join(ana, { key: K })
    expect(await as('PATCH', url(P), { approval: 'admin' })).toEqual(OK)
    expect((await list(admin))[0].approval).toBe('admin')
    expect(join(ana, { key: K })).toBe('pending')
    expect(join(marko, { key: K })).toBe('pending')
    expect(await as('PATCH', url(P), { approval: null })).toEqual(OK)
    expect((await list(admin))[0].approval).toBe('off')
    expect([ana, marko].map(status)).toEqual(['member', 'member'])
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
    expect(projectRow(db)).toEqual({ id: P, key_hash: null, approval: 'admin', created: t0 })
    expect(db.prepare('SELECT * FROM member').all().map(r => ({ ...r }))).toEqual([{
      project: P, person: guest.id, removed: 1, let_in: 0, key_hash: null, proved: null, says_approval: 0,
      name: null, named: null, servers: null,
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
    expect(await list(admin)).toMatchObject([{ id: P, name: null, approval: 'admin', status: null }])
    expect(await as('PATCH', url(P), { acceptKeyOf: ana.id })).toEqual(OK)
    expect(projectRow(db)).toMatchObject({ key_hash: hashToken(K), approval: 'admin' })
    expect(await list(admin)).toMatchObject([{ id: P, name: 'Orchard' }])
    expect([ana, marko, guest].map(status)).toEqual(['member', 'pending', 'removed'])
  })

  test('show an admin a forgotten project that only somebody who was removed reports', async () => {
    const { admin, ana, as, list, join } = await server()
    join(ana, { key: K })
    await as('PUT', url(P, ana.id), { status: 'removed' })
    await as('DELETE', url(P))
    expect(await list(admin)).toEqual([])
    join(ana, { key: K, name: 'Ana\'s name' })
    expect(await list(admin)).toMatchObject([{ id: P, name: null, people: [{ status: 'removed', reportedName: 'Ana\'s name' }] }])
    // So they can be let back in.
    expect(await as('PUT', url(P, ana.id), { status: 'member', keepKey: true })).toEqual(OK)
    expect(await list(ana)).toMatchObject([{ id: P, name: 'Ana\'s name', status: 'member' }])
  })

  test('let an admin who reports a forgotten project be a member', async () => {
    const { db, admin, ana, as, join, name } = await server()
    join(ana, { key: K })
    await as('DELETE', url(P))
    expect(join(admin, { key: K })).toBe('member')
    expect(projectRow(db)).toMatchObject({ key_hash: null, approval: 'admin' })
    expect(await name()).toBe('Orchard')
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

  test('refuse a trial as they refuse the change, and take nothing else for a trial', async () => {
    const { app, db, admin, ana, marko, guest, send, join } = await server()
    join(ana, { key: K })
    join(marko, { key: OTHER })
    const tell = vi.spyOn(app.events, 'tell')
    const before = everyRow(db)
    for (const [method, to, body, by = admin] of [
      ['PUT', url(P, marko.id), { status: 'member' }], ['PUT', url(P, 'nobody'), { status: 'member' }],
      ['PUT', url(P, guest.id), { status: 'removed' }], ['PUT', url(P, ana.id), { status: 'pending' }],
      ['PATCH', url(P), { acceptKeyOf: guest.id }], ['PATCH', url(P), { letIn: [ana.id] }],
      ['PATCH', url(P), { approval: 'off' }], ['DELETE', url('unknown'), undefined],
      ['PUT', url(P, ana.id), { status: 'member' }, ana], ['PATCH', url(P), {}, ana], ['DELETE', url(P), undefined, ana],
      ['PUT', url(P, ana.id), { status: 'member' }, { cookie: '' }], ['PATCH', url(P), {}, { cookie: '' }],
      ['DELETE', url(P), undefined, { cookie: '' }],
    ] as [Method, string, object | undefined, { cookie: string }?][]) {
      const [code, answer] = await send(by.cookie, method, `${to}?trial=1`, body)
      expect(code, `${method} ${to}`).toBeGreaterThanOrEqual(400)
      expect([code, answer]).toEqual(await send(by.cookie, method, to, body))
    }
    // Whoever writes it another way must not make the change by that.
    for (const query of ['trial', 'trial=', 'trial=0', 'trial=true', 'trail=1', 'trial=1&trial=1']) {
      for (const [method, to, body] of [
        ['PUT', url(P, ana.id), { status: 'removed' }], ['PATCH', url(P), { approval: 'admin' }], ['DELETE', url(P), undefined],
      ] as const) expect((await send(admin.cookie, method, `${to}?${query}`, body))[0], `${method} ${query}`).toBe(400)
    }
    expect(everyRow(db)).toEqual(before)
    expect(tell).not.toHaveBeenCalled()
  })

  test('let who loses the role of admin stay only where the key or an admin lets them in', async () => {
    const { db, admin, ana, marko, guest, as, list, join } = await server()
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
      await as('PUT', url(id, ana.id), { status: 'member', keepKey: true })
      for (const who of [marko, guest]) expect(join(who, { id, ...second, name: `${id} of an admin` })).toBe('member')
    }
    await as('PUT', url('let-in', marko.id), { status: 'member', keepKey: true })
    await as('PUT', url('removed', marko.id), { status: 'removed' })
    const statuses = (who: { id: string }) => ids.map(id => statusOf(db, who.id, id))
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
    const { db, ana, marko, as, join, status, name } = await server()
    db.prepare('UPDATE person SET admin = 1 WHERE id = ?').run(marko.id)
    join(ana, { key: K })
    join(marko, { key: OTHER, name: 'Marko\'s name' })
    expect(await name()).toBe('Marko\'s name')
    // Who gets the role that they have loses nothing.
    await as('PATCH', `/api/v1/people/${marko.id}`, { admin: true })
    expect(status(marko)).toBe('member')
    await as('PATCH', `/api/v1/people/${marko.id}`, { admin: false })
    expect(await name()).toBe('Orchard')
  })

  test('take every id that the contract allows', async () => {
    const { db, ana, as, join } = await server()
    const id = `a/b?c%2F#${'x'.repeat(291)}`
    join(ana, { id, key: K })
    expect(await as('PATCH', url(id), { approval: 'admin' })).toEqual(OK)
    expect(projectRow(db, id)!.approval).toBe('admin')
    expect(await as('DELETE', url(id))).toEqual(OK)
    expect(projectRow(db, id)).toMatchObject({ key_hash: null })
  })
})

describe('stories, through the reports and the routes', () => {
  const NAMES = ['Ana', 'Marko', 'Eve', 'Admin'] as const
  type Name = typeof NAMES[number]
  const K1 = 'wbp_one'
  const K2 = 'wbp_two'
  const MADE_UP = 'wbp_made_up'
  const WORD = 'says approval'
  const OTHER_KEY = 'Their key is not the project\'s. Accept their key, or let them in and keep the project\'s key'

  async function story() {
    const { app, db } = await startApp({ now: () => t0 })
    const who = Object.fromEntries(NAMES.map(name => [name, signedIn(app, { name, admin: name === 'Admin' })])) as
      Record<Name, ReturnType<typeof signedIn>>
    const keys = Object.fromEntries(NAMES.map(name => [name, createKey(db, who[name].id, 'workstation', t0).key]))
    let seq = 0

    // One report with one session of the project. Returns the person's status.
    const reports = async (name: Name, key: string, word?: typeof WORD) => {
      const payload: Report = {
        v: 1, reporter: { id: '4c1a8f3e-92d7-4b05-bc6e-27a0f5d1983b', seq: ++seq, version: '0.1.0', scope: 'work' },
        projects: [ref({ name: `${name}'s name`, key, ...(word && { approval: 'admin' }) })],
        sessions: [{ id: name, kind: 'interactive', state: 'working', since: at, startedAt: at, summary: 'notes', project: P }],
        ended: [],
      }
      const res = await app.inject({
        method: 'POST', url: '/api/v1/report', payload, headers: { authorization: `Bearer ${keys[name]}` },
      })
      expect(res.statusCode).toBe(200)
      return res.json().projects[0].status
    }
    const send = async (name: Name, method: 'GET' | 'PUT' | 'PATCH' | 'DELETE', path: string, payload?: object) => {
      const res = await app.inject({ method, url: `/api/v1/${path}`, payload, headers: { cookie: who[name].cookie } })
      return [res.statusCode, res.json()] as [number, any]
    }
    const done = async (...request: Parameters<typeof send>) => expect(await send(...request)).toEqual([200, { ok: true }])
    // Asks what a change would do. Nothing changes by that, and nobody hears of it.
    const tried = async (...[by, method, path, payload]: Parameters<typeof send>) => {
      const before = everyRow(db)
      const tell = vi.spyOn(app.events, 'tell')
      const answer = await send(by, method, `${path}?trial=1`, payload)
      expect(tell).not.toHaveBeenCalled()
      tell.mockRestore()
      expect(everyRow(db)).toEqual(before)
      return answer
    }
    const standing = () => {
      const { approval, key_hash } = projectRow(db)!
      return { approval, key_hash, people: NAMES.map(name => statusOf(db, who[name].id) ?? null) }
    }
    // Makes a change of the project, which does exactly what its trial said. Returns that in words.
    const changed = async (...request: Parameters<typeof send>): Promise<string[]> => {
      const [code, said] = await tried(...request) as [number, Outcome]
      expect(code).toBe(200)
      const before = standing()
      await done(...request)
      const after = standing()
      const isAdmin = (name: Name) => db.prepare('SELECT admin FROM person WHERE id = ?').get(who[name].id)!.admin === 1
      expect(said).toEqual({
        approval: { before: before.approval, after: after.approval },
        key: before.key_hash === after.key_hash ? 'same' : 'new',
        changes: NAMES.map((name, i) => ({ id: who[name].id, name, before: before.people[i], after: after.people[i] }))
          .filter(one => one.before !== one.after).sort((a, b) => a.name < b.name ? -1 : 1)
          .map(one => ({ ...one, stillSees: one.after === 'removed' && isAdmin(one.name) })),
      })
      return [
        `approval ${said.approval.before} > ${said.approval.after}`, `${said.key} key`,
        ...said.changes.map(one => `${one.name} ${one.before} > ${one.after}${one.stillSees ? ', still sees it' : ''}`),
      ]
    }
    const put = (name: Name, body: object, by: Name = 'Admin') =>
      [by, 'PUT', `projects/${P}/people/${who[name].id}`, body] as const
    const admin = {
      letsIn: (name: Name, more: object = {}, by?: Name) => changed(...put(name, { status: 'member', ...more }, by)),
      letsInPlainly: async (name: Name) => {
        const said = await tried(...put(name, { status: 'member' }))
        expect(await send(...put(name, { status: 'member' }))).toEqual(said)
        return said
      },
      removes: (name: Name) => changed(...put(name, { status: 'removed' })),
      accepts: (name: Name, by: Name = 'Admin') => changed(by, 'PATCH', `projects/${P}`, { acceptKeyOf: who[name].id }),
      changes: (body: object) => changed('Admin', 'PATCH', `projects/${P}`, body),
      forgets: () => changed('Admin', 'DELETE', `projects/${P}`),
      makesAdmin: (name: Name, is: boolean) => done('Admin', 'PATCH', `people/${who[name].id}`, { admin: is }),
      approval: async () => (await send('Admin', 'GET', 'projects'))[1][0]?.approval,
    }

    // Exactly these are in. Asks for each pair of people: whoever is in, or is an admin, sees the work of
    // whoever is in, and nobody sees anything else but their own.
    const areIn = async (...names: Name[]) => {
      const sessions = db.prepare('SELECT id, person, project FROM session').all() as
        { id: Name; person: string; project: string | null }[]
      const expected: string[] = []
      const actual: string[] = []
      for (const viewer of NAMES) {
        const manages = db.prepare('SELECT admin FROM person WHERE id = ?').get(who[viewer].id)!.admin === 1
        for (const session of sessions) {
          const works = (manages || names.includes(viewer)) && names.includes(session.id)
          expected.push(`${viewer} > ${session.id}: ${viewer === session.id ? 'all' : works ? 'work' : 'none'}`)
          actual.push(`${viewer} > ${session.id}: ${maySee(db, who[viewer].id, session)}`)
        }
        // And what the server tells them: their own status, and nobody else's word for the project.
        const [, list] = await send(viewer, 'GET', 'projects') as [number, ListedProject[]]
        if (names.includes(viewer)) expect(list, viewer).toMatchObject([{ id: P, status: 'member' }])
        else if (!manages && list.length > 0) {
          expect(list, viewer).toEqual([{ id: P, name: `${viewer}'s name`, status: expect.not.stringMatching('member'), servers: [] }])
        }
      }
      expect(actual).toEqual(expected)
    }
    return { reports, admin, areIn }
  }

  test('a. an outsider reads a public key, and reports first without the word', async () => {
    const { reports, admin, areIn } = await story()
    expect(await reports('Eve', K1)).toBe('member')
    await areIn('Eve')
    expect(await reports('Ana', K1, WORD)).toBe('pending')
    await areIn()
    expect(await reports('Eve', K1)).toBe('pending')
    await areIn()
    await admin.letsIn('Ana')
    await areIn('Ana')
    expect(await reports('Ana', K1, WORD)).toBe('member')
    expect(await reports('Eve', K1)).toBe('pending')
    await areIn('Ana')
  })

  test('b. a repository turns public with a new key', async () => {
    const { reports, admin, areIn } = await story()
    expect(await reports('Ana', K1)).toBe('member')
    expect(await reports('Marko', K2, WORD)).toBe('pending')
    expect(await reports('Eve', K2, WORD)).toBe('pending')
    await areIn('Ana')
    expect(await admin.accepts('Marko'))
      .toEqual(['approval null > admin', 'new key', 'Ana member > pending', 'Marko pending > member'])
    await areIn('Marko')
    expect(await reports('Eve', K2)).toBe('pending')
    expect(await reports('Ana', K2, WORD)).toBe('pending')
    expect(await reports('Marko', K2, WORD)).toBe('member')
    await areIn('Marko')
    expect(await admin.letsIn('Ana')).toEqual(['approval admin > admin', 'same key', 'Ana pending > member'])
    await areIn('Ana', 'Marko')
    expect(await reports('Eve', K2, WORD)).toBe('pending')
    await areIn('Ana', 'Marko')
  })

  test('c. somebody who was removed reports the project after it was forgotten', async () => {
    const { reports, admin, areIn } = await story()
    await reports('Ana', K1)
    expect(await reports('Eve', K1)).toBe('member')
    await areIn('Ana', 'Eve')
    await admin.removes('Eve')
    await areIn('Ana')
    await admin.forgets()
    await areIn()
    expect(await reports('Eve', K1)).toBe('removed')
    await areIn()
    expect(await reports('Ana', K1)).toBe('pending')
    await areIn()
    await admin.accepts('Ana')
    await areIn('Ana')
    expect(await reports('Eve', K1)).toBe('removed')
    await areIn('Ana')
  })

  test('d. a private repository, where nobody says the word, gets a new key', async () => {
    const { reports, admin, areIn } = await story()
    expect(await reports('Ana', K1)).toBe('member')
    expect(await reports('Marko', K1)).toBe('member')
    await areIn('Ana', 'Marko')
    expect(await reports('Ana', K2)).toBe('member')
    await areIn('Ana', 'Marko')
    expect(await admin.accepts('Ana')).toEqual(['approval null > null', 'new key', 'Marko member > pending'])
    await areIn('Ana')
    expect(await reports('Marko', K1)).toBe('pending')
    await areIn('Ana')
    expect(await reports('Marko', K2)).toBe('member')
    await areIn('Ana', 'Marko')
    expect(await admin.approval()).toBeNull()
  })

  test('e. an outsider finds the old key in the history of a repository that turned public', async () => {
    const { reports, admin, areIn } = await story()
    await reports('Ana', K1)
    await reports('Marko', K1)
    await areIn('Ana', 'Marko')
    expect(await reports('Ana', K2, WORD)).toBe('pending')
    await areIn()
    expect(await reports('Marko', K2, WORD)).toBe('pending')
    await areIn()
    expect(await reports('Eve', K1)).toBe('pending')
    await areIn()
    await admin.accepts('Ana')
    await areIn('Ana')
    await admin.letsIn('Marko')
    await areIn('Ana', 'Marko')
    expect(await reports('Eve', K1)).toBe('pending')
    expect(await reports('Eve', K2)).toBe('pending')
    await areIn('Ana', 'Marko')
  })

  test('f. an outsider reports first, with a made-up key', async () => {
    const { reports, admin, areIn } = await story()
    await reports('Eve', MADE_UP)
    expect(await reports('Ana', K1)).toBe('pending')
    await areIn('Eve')
    expect(await admin.letsInPlainly('Ana')).toEqual([409, { error: OTHER_KEY }])
    await areIn('Eve')
    expect(await admin.accepts('Ana'))
      .toEqual(['approval null > null', 'new key', 'Ana pending > member', 'Eve member > pending'])
    await areIn('Ana')
    expect(await reports('Eve', MADE_UP)).toBe('pending')
    await areIn('Ana')
  })

  test('g. an admin asks for the approval by hand, and names nobody', async () => {
    const { reports, admin, areIn } = await story()
    await reports('Eve', K1)
    await reports('Ana', K1)
    await areIn('Ana', 'Eve')
    expect(await admin.changes({ approval: 'admin' }))
      .toEqual(['approval null > admin', 'same key', 'Ana member > pending', 'Eve member > pending'])
    await areIn()
    expect(await reports('Eve', K1)).toBe('pending')
    expect(await reports('Ana', K1)).toBe('pending')
    await areIn()
  })

  test('h. a repository turns public after the approval was switched off', async () => {
    const { reports, admin, areIn } = await story()
    await reports('Ana', K1)
    await admin.changes({ approval: 'admin' })
    await areIn()
    expect(await admin.changes({ approval: null })).toEqual(['approval admin > off', 'same key', 'Ana pending > member'])
    await areIn('Ana')
    await reports('Marko', K2, WORD)
    await reports('Eve', K2)
    await areIn('Ana')
    expect(await admin.accepts('Marko'))
      .toEqual(['approval off > admin', 'new key', 'Ana member > pending', 'Marko pending > member'])
    await areIn('Marko')
    expect(await reports('Eve', K2)).toBe('pending')
    await areIn('Marko')
  })

  test('i. a server admin, also one who let themselves in, loses the role', async () => {
    for (const does of ['nothing', 'lets themselves in', 'accepts their own key'] as const) {
      const { reports, admin, areIn } = await story()
      await reports('Ana', K1)
      await admin.makesAdmin('Marko', true)
      expect(await reports('Marko', K2)).toBe('member')
      await areIn('Ana', 'Marko')
      if (does === 'lets themselves in') await admin.letsIn('Marko', { keepKey: true }, 'Marko')
      if (does === 'accepts their own key') {
        await admin.accepts('Marko', 'Marko')
        await areIn('Marko')
        await admin.changes({ approval: 'admin' })
      }
      const others: Name[] = does === 'accepts their own key' ? [] : ['Ana']
      await areIn(...others, 'Marko')
      await admin.makesAdmin('Marko', false)
      await areIn(...others)
      expect(await reports('Marko', K2)).toBe('pending')
      await areIn(...others)
      if (does === 'accepts their own key') continue
      expect(await reports('Marko', K1)).toBe('member')
      await areIn(...others, 'Marko')
    }
  })

  test('i. a server admin who has shown the key stays without the role, where no approval is needed', async () => {
    const { reports, admin, areIn } = await story()
    await reports('Ana', K1)
    await admin.makesAdmin('Marko', true)
    await reports('Marko', K1)
    await admin.makesAdmin('Marko', false)
    await areIn('Ana', 'Marko')
  })

  test('letting somebody in who said the word makes others wait, and removing a server admin hides nothing from them', async () => {
    const { reports, admin, areIn } = await story()
    await reports('Ana', K1)
    await reports('Marko', K2, WORD)
    expect(await admin.letsIn('Marko', { keepKey: true }))
      .toEqual(['approval null > admin', 'same key', 'Ana member > pending', 'Marko pending > member'])
    await admin.makesAdmin('Marko', true)
    expect(await admin.removes('Marko'))
      .toEqual(['approval admin > admin', 'same key', 'Marko member > removed, still sees it'])
    expect(await admin.removes('Ana')).toEqual(['approval admin > admin', 'same key', 'Ana pending > removed'])
    await areIn()
    expect(await admin.letsIn('Marko', { keepKey: true }))
      .toEqual(['approval admin > admin', 'same key', 'Marko removed > member'])
    expect(await admin.letsIn('Eve')).toEqual(['approval admin > admin', 'same key', 'Eve null > member'])
    // Nobody sees anything of a project that is forgotten, not even an admin.
    expect(await admin.forgets())
      .toEqual(['approval admin > admin', 'new key', 'Eve member > null', 'Marko member > null'])
  })

  // Five cases in which the first rules left an outsider in: nobody looked at the word at the time.
  describe('the word of somebody who had no say yet', () => {
    async function waiting() {
      const told = await story()
      await told.reports('Eve', K1)
      await told.areIn('Eve')
      return told
    }

    test('1. counts once an admin lets them in', async () => {
      const { reports, admin, areIn } = await waiting()
      expect(await reports('Marko', K2, WORD)).toBe('pending')
      await areIn('Eve')
      await admin.letsIn('Marko', { keepKey: true })
      expect(await admin.approval()).toBe('admin')
      await areIn('Marko')
    })

    test('2. counts at once from a server admin, whose first report it is', async () => {
      const { reports, admin, areIn } = await waiting()
      expect(await reports('Admin', K2, WORD)).toBe('member')
      expect(await admin.approval()).toBe('admin')
      await areIn('Admin')
    })

    test('3. counts once they get the role of admin', async () => {
      const { reports, admin, areIn } = await waiting()
      await reports('Marko', K2, WORD)
      await admin.makesAdmin('Marko', true)
      expect(await admin.approval()).toBe('admin')
      await areIn('Marko')
    })

    test('4. does not count from somebody who was removed, until they are let back in', async () => {
      const { reports, admin, areIn } = await waiting()
      await reports('Ana', K1)
      await areIn('Ana', 'Eve')
      await admin.removes('Ana')
      expect(await reports('Ana', K1, WORD)).toBe('removed')
      expect(await admin.approval()).toBeNull()
      await areIn('Eve')
      await admin.letsIn('Ana')
      expect(await admin.approval()).toBe('admin')
      await areIn('Ana')
    })

    test('5. counts with a new key, after the approval was switched off', async () => {
      const { reports, admin, areIn } = await story()
      await reports('Ana', K1)
      await admin.letsIn('Ana')
      await admin.changes({ approval: null })
      await reports('Ana', K1, WORD)
      await reports('Marko', K2)
      await reports('Eve', K2)
      expect(await admin.approval()).toBe('off')
      await areIn('Ana')
      await admin.accepts('Marko')
      expect(await admin.approval()).toBe('admin')
      await areIn('Ana', 'Marko')
    })
  })

  test('the word of somebody who was removed does not count with a new key either, in whatever order', async () => {
    for (const first of ['the word', 'the new key']) {
      const { reports, admin, areIn } = await story()
      await reports('Ana', K1)
      await admin.removes('Ana')
      await reports('Marko', K2)
      await reports('Eve', K2)
      if (first === 'the word') await reports('Ana', K2, WORD)
      await admin.accepts('Marko')
      if (first === 'the new key') await reports('Ana', K2, WORD)
      expect(await admin.approval()).toBeNull()
      await areIn('Marko', 'Eve')
    }
  })
})
