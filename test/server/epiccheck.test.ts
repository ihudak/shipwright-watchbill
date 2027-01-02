import { describe, expect, test } from 'vitest'
import { Value } from 'typebox/value'
import { type EpicCheck, EpicCheckAnswer, type Report, type ReportedSession } from '../../contract/report.ts'
import { whoElse } from '../../server/epiccheck.ts'
import { applyReport } from '../../server/intake.ts'
import { createKey } from '../../server/keys.ts'
import { setStatus } from '../../server/projects.ts'
import { addPerson, memoryDb, post, signedIn, startApp } from '../helpers.ts'

const t0 = Date.parse('2026-12-31T10:00:00Z')
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const P = '3f2b8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b10'
const ref = { id: P, name: 'Orchard', key: 'wbp_example-orchard' }
const PRIVATE = `addr:${'ab'.repeat(32)}`
const iso = (ms: number) => new Date(ms).toISOString()

// A session of Orchard that runs a command on ORCH-010.
const session = (id: string, more: Partial<ReportedSession> = {}): ReportedSession => ({
  id, kind: 'interactive', state: 'working', since: iso(t0 - HOUR), startedAt: iso(t0 - 2 * HOUR), summary: id,
  project: P, epic: { key: 'ORCH-010' }, command: { name: 'implement', works: true, startedAt: iso(t0 - HOUR) },
  ...more,
})
const command = (startedAt: number, endedAt?: number) =>
  ({ name: 'implement', works: true, startedAt: iso(startedAt), ...(endedAt !== undefined && { endedAt: iso(endedAt) }) })

const check = (more: Partial<EpicCheck> = {}): EpicCheck =>
  ({ v: 1, scope: 'everything', project: ref, key: 'ORCH-010', sessionId: 'asking', ...more })

let seq = 0
const report = (reporter: string, sessions: ReportedSession[], more: Partial<Report> = {}): Report => ({
  v: 1, reporter: { id: reporter, seq: ++seq, version: '1', scope: 'everything' },
  machine: { name: 'workstation', os: 'Linux', arch: 'x86_64', cores: 8, memoryBytes: 32e9 },
  projects: [ref], sessions, ended: [], ...more,
})

// Ana and Marko are in Orchard.
function setUp() {
  const db = memoryDb()
  const ana = addPerson(db, 'Ana')
  const marko = addPerson(db, 'Marko')
  const send = (person: string, r: Report, now = t0) => applyReport(db, person, r, now)
  send(marko, report('m', []))
  send(ana, report('a', []))
  // The server started long ago.
  const ask = (person: string, more: Partial<EpicCheck> = {}, now = t0) => whoElse(db, person, check(more), now, t0 - DAY)
  return { db, ana, marko, send, ask }
}

const count = (db: ReturnType<typeof memoryDb>, table: string) =>
  Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n)

describe('who else is on the Epic', () => {
  test('a colleague who runs a command on it, with no machine', () => {
    const { ana, marko, send, ask } = setUp()
    send(marko, report('m', [session('m1')]))
    const answer = ask(ana, {}, t0 + 1000)
    expect(answer).toEqual({
      status: 'member',
      others: [{
        person: 'Marko', you: false, command: 'implement', kind: 'running', since: iso(t0 - HOUR), lastSeen: iso(t0),
      }],
    })
    expect(Value.Check(EpicCheckAnswer, answer)).toBe(true)
  })

  test('one\'s own session on another machine, with its name, and never the asking session', () => {
    const { ana, send, ask } = setUp()
    send(ana, report('a', [session('asking')]))
    send(ana, report('b', [session('other')], {
      machine: { name: 'mini', os: 'Linux', arch: 'x86_64', cores: 8, memoryBytes: 32e9 },
    }))
    expect(ask(ana).others).toMatchObject([{ person: 'Ana', you: true, machine: 'mini' }])
    expect(ask(ana).others).toHaveLength(1)
  })

  test('a colleague\'s session with the same id as the asking one is in the answer', () => {
    const { ana, marko, send, ask } = setUp()
    send(marko, report('m', [session('asking')]))
    expect(ask(ana).others).toMatchObject([{ person: 'Marko' }])
  })

  test('open where the command has ended, since its end', () => {
    const { ana, marko, send, ask } = setUp()
    send(marko, report('m', [session('m1', { command: command(t0 - HOUR, t0 - 60_000) })]))
    expect(ask(ana).others).toMatchObject([{ kind: 'open', since: iso(t0 - 60_000) }])
  })

  test('silent by the rule of the wall, also where the command has ended', () => {
    const { ana, marko, send, ask } = setUp()
    send(marko, report('m', [session('m1', { command: command(t0 - HOUR, t0 - 60_000) })]))
    expect(ask(ana, {}, t0 + 120_000).others).toMatchObject([{ kind: 'open' }])
    expect(ask(ana, {}, t0 + 121_000).others).toMatchObject([{ kind: 'silent', since: iso(t0 - HOUR), lastSeen: iso(t0) }])
  })

  test('not a crashed or a dismissed one', () => {
    const { db, ana, marko, send, ask } = setUp()
    send(marko, report('m', [session('crashed'), session('gone')]))
    send(marko, report('m', [session('gone')], { ended: [{ id: 'crashed', how: 'crashed', at: iso(t0) }] }))
    db.prepare('UPDATE session SET dismissed = ? WHERE id = ?').run(t0, 'gone')
    expect(ask(ana).others).toEqual([])
  })

  test('not one without a command, or with a command that does no work', () => {
    const { ana, marko, send, ask } = setUp()
    send(marko, report('m', [
      session('none', { command: undefined }),
      session('looks', { command: { name: 'ready', works: false, startedAt: iso(t0) } }),
      session('no-epic', { epic: undefined }),
    ]))
    expect(ask(ana).others).toEqual([])
  })

  test('only the same key, in any case, and in the same project', () => {
    const { ana, marko, send, ask } = setUp()
    const bookstore = { id: '9c1e7d52-6d4e-4f0a-9b7c-2e5a1d8c4b10', name: 'Bookstore' }
    send(marko, report('m', [
      session('spec', { epic: { key: 'ORCH-010-03' } }),
      session('elsewhere', { project: bookstore.id }),
    ], { projects: [ref, bookstore] }))
    expect(ask(ana).others).toEqual([])
    expect(ask(ana, { key: 'orch-010-03' }).others).toHaveLength(1)
    expect(ask(ana, { key: 'ORCH-010-0' }).others).toEqual([])
  })

  test('the running first, then the open, then the silent, the newest first', () => {
    const { ana, marko, send, ask } = setUp()
    const later = t0 + HOUR
    const named = (name: string, startedAt: number, endedAt?: number) =>
      session(name, { command: { ...command(startedAt, endedAt), name } })
    send(marko, report('quiet', [named('silent-old', t0 - 3 * HOUR), named('silent-new', t0 - 2 * HOUR)]), t0)
    send(marko, report('m', [
      named('open-old', t0 - 5 * HOUR, t0 - 4 * HOUR), named('running-old', t0 - 6 * HOUR),
      named('open-new', t0 - 7 * HOUR, t0), named('running-new', t0 - 30_000),
    ]), later)
    expect(ask(ana, {}, later).others.map(o => o.command))
      .toEqual(['running-new', 'running-old', 'open-new', 'open-old', 'silent-new', 'silent-old'])
  })

  test('at most 20, the first after sorting', () => {
    const { ana, marko, send, ask } = setUp()
    send(marko, report('m', [
      ...Array.from({ length: 25 }, (_, i) => session(`open${i}`, { command: command(t0 - HOUR, t0) })),
      session('runs'),
    ]))
    const { others } = ask(ana)
    expect(others).toHaveLength(20)
    expect(others[0]!.kind).toBe('running')
  })
})

describe('the asking person', () => {
  test('who never reported anything joins the project by the check', () => {
    const { db, marko, send } = setUp()
    const eve = addPerson(db, 'Eve')
    const bookstore = { id: '9c1e7d52-6d4e-4f0a-9b7c-2e5a1d8c4b10', name: 'Bookstore', key: 'wbp_example-bookstore' }
    send(marko, report('m', [session('m1', { project: bookstore.id, epic: { key: 'BOOK-2' } })], { projects: [bookstore] }))
    const ask = () => whoElse(db, eve, check({ project: bookstore, key: 'BOOK-2' }), t0, t0 - DAY)
    expect(ask()).toMatchObject({ status: 'member', others: [{ person: 'Marko' }] })
    expect(db.prepare('SELECT status FROM membership WHERE person = ?').get(eve)!.status).toBe('member')
  })

  test('can be the first that the server hears of a project', () => {
    const { db, ana, ask } = setUp()
    const project = { id: '9c1e7d52-6d4e-4f0a-9b7c-2e5a1d8c4b10', name: 'Lantern', key: 'wbp_example-lantern' }
    expect(ask(ana, { project })).toEqual({ status: 'member', others: [] })
    expect(count(db, 'project')).toBe(2)
  })

  test.each(['pending', 'removed'] as const)('who is %s gets their own sessions and nothing else', (status) => {
    const { db, ana, marko, send, ask } = setUp()
    const eve = addPerson(db, 'Eve')
    send(marko, report('m', [session('m1')]))
    const project = status === 'pending' ? { ...ref, key: 'wbp_another' } : ref
    send(eve, report('e', [session('e1')], { projects: [project] }))
    if (status === 'removed') {
      const admin = addPerson(db, 'Admin')
      setStatus(db, P, eve, 'removed', { by: admin })
    }
    expect(ask(eve, { project })).toEqual({
      status, others: [expect.objectContaining({ person: 'Eve', you: true, machine: 'workstation' })],
    })
    expect(ask(ana).others.map(o => o.person)).toEqual(['Marko'])
  })

  test('changes nothing but their own row, and leaves the servers that a report stored', () => {
    const { db, ana, send, ask } = setUp()
    send(ana, report('a', [session('a1')], { projects: [{ ...ref, servers: ['http://watchbill.example.com'] }] }))
    const rest = () => ['project', 'private_project', 'session', 'reporter', 'person']
      .map(table => db.prepare(`SELECT * FROM ${table}`).all())
    const before = rest()
    ask(ana, { project: { ...ref, name: 'Orchard 2' } }, t0 + 1000)
    expect(rest()).toEqual(before)
    expect(db.prepare('SELECT name, servers FROM member WHERE person = ?').get(ana))
      .toEqual({ name: 'Orchard 2', servers: '["http://watchbill.example.com"]' })
  })

  test('gives a name that is cleaned as that of a report is, and not an empty one', () => {
    const { db, ana, ask } = setUp()
    ask(ana, { project: { ...ref, name: 'Orch\u0007ard\nnew' } })
    expect(db.prepare('SELECT name FROM member WHERE person = ?').get(ana)!.name).toBe('Orchard new')
    expect(() => ask(ana, { project: { ...ref, name: '\u0007' } })).toThrow('project.name is empty')
  })

  test('of a private project gets their own sessions, and asking leaves no row behind', () => {
    const { db, ana, marko, send, ask } = setUp()
    const project = { id: PRIVATE, name: 'Lantern' }
    send(marko, report('m', [session('m1', { project: PRIVATE })], { projects: [project] }))
    const rows = count(db, 'private_project')
    expect(ask(ana, { project })).toEqual({ status: 'member', others: [] })
    expect(count(db, 'private_project')).toBe(rows)
    send(ana, report('a', [session('a1', { project: PRIVATE })], { projects: [project] }))
    expect(ask(ana, { project }).others).toMatchObject([{ person: 'Ana', you: true }])
    expect(count(db, 'private_project')).toBe(rows + 1)
  })
})

test('from a machine that has not fetched the identity it is about the same project', () => {
  const { db, ana, marko, send, ask } = setUp()
  const project = { id: PRIVATE, name: 'orchard-specs' }
  send(marko, report('m', [session('m1')]))
  expect(ask(ana, { project })).toEqual({ status: 'member', others: [] })
  send(ana, report('a', [session('a1')], { projects: [{ ...ref, was: PRIVATE }] }))
  send(ana, report('b', [session('b1', { project: PRIVATE })], { projects: [project] }))
  const before = db.prepare('SELECT * FROM member ORDER BY person').all()
  const answer = ask(ana, { project })
  expect(answer.status).toBe('member')
  expect(answer.others.map(o => [o.person, o.you]).toSorted()).toEqual([['Ana', true], ['Ana', true], ['Marko', false]])
  expect([db.prepare('SELECT * FROM member ORDER BY person').all(), count(db, 'private_project')]).toEqual([before, 0])
  // Marko has said nothing of it: his own address stands for itself.
  expect(ask(marko, { project })).toEqual({ status: 'member', others: [] })
})

test('1000 sessions of the project are answered in under 50 ms', () => {
  const { db, ana, send, ask } = setUp()
  for (let i = 0; i < 10; i++) {
    const person = addPerson(db, `Person${i}`)
    send(person, report(`r${i}`, Array.from({ length: 100 }, (_, n) => session(`s${i}-${n}`))))
  }
  send(ana, report('a', []))
  // The best of five, since something else can run beside them.
  const times = Array.from({ length: 5 }, () => {
    const start = performance.now()
    expect(ask(ana).others).toHaveLength(20)
    return performance.now() - start
  })
  expect(Math.min(...times)).toBeLessThan(50)
})

describe('POST /api/v1/epic-check', () => {
  async function served() {
    const { app, db } = await startApp({ now: () => t0 })
    const ana = signedIn(app, 'Ana')
    const marko = signedIn(app, 'Marko')
    applyReport(db, marko.id, report('m', [session('m1')]), t0)
    const { key } = createKey(db, ana.id, 'mini', t0)
    const ask = (body: object, authorization = `Bearer ${key}`) =>
      post(app, '/api/v1/epic-check', body, { authorization })
    return { app, db, ana, marko, ask }
  }

  test('answers who has a key', async () => {
    const { ask } = await served()
    const res = await ask(check())
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ status: 'member', others: [{ person: 'Marko', kind: 'running' }] })
  })

  test('not without one, also with a sign-in', async () => {
    const { app, ana, ask } = await served()
    expect((await ask(check(), 'Bearer wbk_wrong')).statusCode).toBe(401)
    expect((await post(app, '/api/v1/epic-check', check(), { cookie: ana.cookie })).statusCode).toBe(401)
  })

  test('refuses a check that the contract does not allow', async () => {
    const { db, ask } = await served()
    for (const [body, answer] of [
      [{}, { field: 'v', error: 'v is missing' }],
      [{ ...check(), v: 2 }, { field: 'v', error: 'This server does not know version 2 of the check', versions: [1] }],
      [{ ...check(), more: 1 }, { field: 'more', error: 'more is a field that the format does not have' }],
      [check({ key: 'with space' }),
        { field: 'key', error: 'key has to be 1 to 300 visible ASCII characters without spaces, and not . or ..' }],
      [check({ scope: 'work', project: { id: PRIVATE, name: 'Lantern' } }),
        { field: 'project.id', error: 'project.id begins with addr:, which is not allowed with scope work' }],
    ] as const) {
      const res = await ask(body)
      expect([res.statusCode, res.json()]).toEqual([400, answer])
    }
    expect(count(db, 'member')).toBe(1)
  })
})
