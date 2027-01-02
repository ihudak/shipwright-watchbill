import { describe, expect, test } from 'vitest'
import type { Report, ReportedSession } from '../../contract/report.ts'
import type { Db } from '../../server/db.ts'
import { applyReport, clean, cleaned } from '../../server/intake.ts'
import { nameFrom, textOrNull } from '../../server/people.ts'
import { createKey } from '../../server/keys.ts'
import { addPerson, memoryDb, post, startApp } from '../helpers.ts'

const t0 = 1_800_000_000_000
const at = '2026-12-31T10:00:00Z'
const R1 = '4c1a8f3e-92d7-4b05-bc6e-27a0f5d1983b'
const ORCHARD = '3f2b8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b10'

const s = (id: string, more: Partial<ReportedSession> = {}): ReportedSession =>
  ({ id, kind: 'interactive', state: 'working', since: at, startedAt: at, summary: 'notes', ...more })

type Parts = Partial<Omit<Report, 'reporter' | 'v'>> & {
  reporter?: string; seq?: number; scope?: 'everything' | 'work'; bye?: true
}
const report = ({ reporter = 'r1', seq = 1, scope = 'everything', bye, ...rest }: Parts = {}): Report => ({
  v: 1, reporter: { id: reporter, seq, version: '0.1.0', scope, ...(bye && { bye }) },
  projects: [], sessions: [], ended: [], ...rest,
})

const machine = (cpu?: number) => ({
  name: 'workstation', os: 'Linux', arch: 'x86_64', cores: 24, memoryBytes: 1024,
  ...(cpu !== undefined && { load: { cpu, memory: 1, disk: 1, seenFrom: 'host' as const } }),
})

function setUp() {
  const db = memoryDb()
  return { db, ana: addPerson(db, 'Ana'), marko: addPerson(db, 'Marko') }
}

const rows = (db: Db) => db.prepare('SELECT * FROM session ORDER BY id').all()
const ids = (db: Db) => rows(db).map(r => r.id)
const row = (db: Db, id: string) => db.prepare('SELECT * FROM session WHERE id = ?').get(id)
const body = (db: Db, id: string) => JSON.parse(row(db, id)!.body_json as string)
const reporterRow = (db: Db, id = 'r1') => db.prepare('SELECT * FROM reporter WHERE id = ?').get(id)!
const gitName = (db: Db, person: string) => db.prepare('SELECT git_name FROM person WHERE id = ?').get(person)!.git_name

describe('a report', () => {
  test('is the whole truth of its reporter', () => {
    const { db, ana } = setUp()
    applyReport(db, ana, report({ seq: 1, sessions: [s('a'), s('b')] }), t0)
    applyReport(db, ana, report({ seq: 2, sessions: [s('b')] }), t0 + 5_000)
    expect(ids(db)).toEqual(['b'])
  })

  test('is stored: what has a column there, the rest as it came', () => {
    const { db, ana } = setUp()
    const session = s('a', {
      state: 'needs-you', reason: 'Asks', startedAt: '2026-12-31T09:00:00Z', project: ORCHARD,
      epic: { key: 'ORCH-010-02' }, place: { screen: 1, desktop: 2, order: 'P1' }, details: { branch: 'main' },
    })
    const answer = applyReport(db, ana,
      report({ sessions: [session], projects: [{ id: ORCHARD, name: 'Orchard', key: 'wbp_key' }], machine: machine(58) }), t0)
    expect(answer).toEqual({ ok: true, projects: [{ id: ORCHARD, status: 'member' }] })
    expect(row(db, 'a')).toMatchObject({
      person: ana, reporter: 'r1', project: ORCHARD, state: 'needs-you', reason: 'Asks',
      since: Date.parse(at), started: Date.parse('2026-12-31T09:00:00Z'), crashed: null, dismissed: null,
    })
    expect(body(db, 'a')).toEqual({
      kind: 'interactive', summary: 'notes', epic: { key: 'ORCH-010-02' },
      place: { screen: 1, desktop: 2, order: 'P1' }, details: { branch: 'main' },
    })
    const reporter = reporterRow(db)
    expect(reporter).toMatchObject({ person: ana, seq: 1, machine: 'workstation', last_seen: t0, bye: null })
    expect(JSON.parse(reporter.machine_json as string)).toEqual({ ...machine(58), loadAt: t0 })
  })

  test('that is older changes nothing', () => {
    const { db, ana } = setUp()
    applyReport(db, ana, report({ seq: 5, sessions: [s('a')] }), t0)
    for (const seq of [4, 5]) {
      expect(applyReport(db, ana, report({ seq, sessions: [], gitName: 'Ana', bye: true }), t0 + 1))
        .toMatchObject({ stale: true })
    }
    expect(ids(db)).toEqual(['a'])
    expect(reporterRow(db)).toMatchObject({ seq: 5, last_seen: t0, bye: null })
    expect(gitName(db, ana)).toBeNull()
  })

  test('moves a session to the reporter that reported it last', () => {
    const { db, ana } = setUp()
    applyReport(db, ana, report({ reporter: 'r1', seq: 1, sessions: [s('a')] }), t0)
    applyReport(db, ana, report({ reporter: 'r2', seq: 1, sessions: [s('a')] }), t0 + 1)
    applyReport(db, ana, report({ reporter: 'r1', seq: 2, sessions: [], ended: [{ id: 'a', how: 'closed', at }] }), t0 + 2)
    expect(row(db, 'a')!.reporter).toBe('r2')
  })

  test('of one person touches nothing of another', () => {
    const { db, ana, marko } = setUp()
    applyReport(db, ana, report({ seq: 7, sessions: [s('a')], machine: machine(1) }), t0)
    applyReport(db, marko, report({ seq: 1, sessions: [s('a', { summary: 'Marko' })] }), t0)
    expect(rows(db)).toHaveLength(2)
    applyReport(db, marko, report({ seq: 2, scope: 'work', ended: [{ id: 'a', how: 'crashed', at }] }), t0 + 1)
    applyReport(db, marko, report({ seq: 3, bye: true, ended: [{ id: 'a', how: 'closed', at }] }), t0 + 2)
    expect(rows(db)).toMatchObject([{ person: ana, crashed: null }])
    expect(db.prepare('SELECT machine, seq FROM reporter WHERE person = ?').get(ana))
      .toEqual({ __proto__: null, machine: 'workstation', seq: 7 })
  })

  test('fills an empty Git name and never changes one that is there', () => {
    const { db, ana } = setUp()
    applyReport(db, ana, report({ seq: 1, gitName: ' \u0007 ' }), t0)
    expect(gitName(db, ana)).toBeNull()
    applyReport(db, ana, report({ seq: 2, gitName: 'Ana\u0007' }), t0)
    applyReport(db, ana, report({ seq: 3, gitName: 'Marko' }), t0)
    expect(gitName(db, ana)).toBe('Ana')
  })

  test('has every text cleaned, however deep, and no id or key', () => {
    const { db, ana } = setUp()
    const dirty = `<b>x</b>\u0007${'a'.repeat(5000)}`
    const cut = `<b>x</b>${'a'.repeat(192)}`
    const id = `a:${'i'.repeat(250)}`
    applyReport(db, ana, report({
      machine: { ...machine(), name: dirty, container: { name: dirty } },
      projects: [{ id, name: 'Orchard' }],
      sessions: [s(id, {
        project: id, summary: dirty, reason: dirty, epic: { key: id, title: dirty },
        place: { screen: 1, desktop: 1, order: dirty },
        details: { addedFolders: [dirty], name: dirty, limits: [{ name: dirty, percent: 1, note: dirty }] },
      })],
    }), t0)
    expect(row(db, id)).toMatchObject({ project: id, reason: cut })
    expect(body(db, id)).toEqual({
      kind: 'interactive', summary: cut, epic: { key: id, title: cut }, place: { screen: 1, desktop: 1, order: cut },
      details: { addedFolders: [cut], name: cut, limits: [{ name: cut, percent: 1, note: cut }] },
    })
    expect(reporterRow(db).machine).toBe(cut)
    expect(JSON.parse(reporterRow(db).machine_json as string)).toMatchObject({ name: cut, container: { name: cut } })
  })

  test('with a time that cannot be read gives 400, names it, and changes nothing', () => {
    const { db, ana } = setUp()
    const bad = '2026-13-45T99:99:99Z'
    const command = { name: 'design', works: true, startedAt: at }
    for (const [field, parts] of [
      ['sessions[0].since', { sessions: [s('a', { since: bad })] }],
      ['sessions[1].startedAt', { sessions: [s('b'), s('a', { startedAt: bad })] }],
      ['sessions[0].command.startedAt', { sessions: [s('a', { command: { ...command, startedAt: bad } })] }],
      ['sessions[0].command.endedAt', { sessions: [s('a', { command: { ...command, endedAt: bad } })] }],
      ['sessions[0].details.limitsAt', { sessions: [s('a', { details: { limitsAt: bad } })] }],
      ['sessions[0].details.limits[1].resetsAt',
        { sessions: [s('a', { details: { limits: [{ name: '7 d', percent: 1 }, { name: '5 h', percent: 1, resetsAt: bad }] } })] }],
      ['ended[0].at', { ended: [{ id: 'a', how: 'closed' as const, at: bad }] }],
    ] as [string, Parts][]) expect(() => applyReport(db, ana, report(parts), t0))
      .toThrow(expect.objectContaining({ statusCode: 400, message: `${field} is a time that does not exist`, field }))
    expect(db.prepare('SELECT count(*) AS n FROM reporter').get()!.n).toBe(0)
  })
})

describe('the end of a session', () => {
  test('a crash stays, a closed session goes', () => {
    const { db, ana } = setUp()
    applyReport(db, ana, report({ seq: 1, sessions: [s('a'), s('b')] }), t0 - 1)
    applyReport(db, ana, report({
      seq: 2, sessions: [], ended: [{ id: 'a', how: 'crashed', at }, { id: 'b', how: 'closed', at }],
    }), t0)
    expect(row(db, 'a')).toMatchObject({
      state: 'stopped', reason: 'ended unexpectedly', crashed: t0, since: Date.parse(at),
    })
    expect(row(db, 'b')).toBeUndefined()
  })

  test('a crash of a session that is not known is ignored', () => {
    const { db, ana } = setUp()
    applyReport(db, ana, report({ ended: [{ id: 'a', how: 'crashed', at }] }), t0)
    expect(rows(db)).toEqual([])
  })

  test('repeated in later reports moves no crash and brings back no dismissed one', () => {
    const { db, ana } = setUp()
    const ended = [{ id: 'a', how: 'crashed' as const, at }]
    applyReport(db, ana, report({ seq: 1, sessions: [s('a')] }), t0)
    applyReport(db, ana, report({ seq: 2, ended }), t0 + 1)
    db.prepare('UPDATE session SET dismissed = ?').run(t0 + 2)
    applyReport(db, ana, report({ seq: 3, ended }), t0 + 3)
    expect(row(db, 'a')).toMatchObject({ crashed: t0 + 1, dismissed: t0 + 2 })
  })

  test('a crashed session that is reported again is running again', () => {
    const { db, ana } = setUp()
    const ended = [{ id: 'a', how: 'crashed' as const, at }]
    applyReport(db, ana, report({ seq: 1, sessions: [s('a')] }), t0)
    applyReport(db, ana, report({ seq: 2, ended }), t0)
    db.prepare('UPDATE session SET dismissed = ?').run(t0)
    // The crash is still repeated: the session list is what is now.
    applyReport(db, ana, report({ seq: 3, sessions: [s('a')], ended }), t0 + 1)
    expect(row(db, 'a')).toMatchObject({ state: 'working', reason: null, crashed: null, dismissed: null })
  })

  test('a dismissed session that is reported again is shown again', () => {
    const { db, ana } = setUp()
    applyReport(db, ana, report({ seq: 1, sessions: [s('a')] }), t0)
    db.prepare('UPDATE session SET dismissed = ?').run(t0)
    applyReport(db, ana, report({ seq: 2, sessions: [s('a')] }), t0 + 1)
    expect(row(db, 'a')!.dismissed).toBeNull()
  })

  test('bye removes the sessions except crashed ones, and keeps the last load', () => {
    const { db, ana } = setUp()
    applyReport(db, ana, report({ seq: 1, sessions: [s('a'), s('b')], machine: machine(58) }), t0)
    applyReport(db, ana, report({ seq: 2, sessions: [s('b')], ended: [{ id: 'a', how: 'crashed', at }], machine: machine(58) }), t0)
    applyReport(db, ana, report({ seq: 3, bye: true, sessions: [s('b')] }), t0 + 1)
    expect(ids(db)).toEqual(['a'])
    expect(reporterRow(db)).toMatchObject({ bye: t0 + 1, last_seen: t0 + 1, machine: 'workstation' })
    expect(JSON.parse(reporterRow(db).machine_json as string)).toEqual({ ...machine(58), loadAt: t0 })

    applyReport(db, ana, report({ seq: 4, bye: true, machine: machine() }), t0 + 2)
    expect(JSON.parse(reporterRow(db).machine_json as string)).toEqual({ ...machine(58), loadAt: t0 })
    applyReport(db, ana, report({ seq: 5, machine: machine() }), t0 + 3)
    expect(JSON.parse(reporterRow(db).machine_json as string)).toEqual(machine())
    expect(reporterRow(db).bye).toBeNull()
  })

  test('a reporter that changes to work leaves no machine and no details behind', () => {
    const { db, ana } = setUp()
    const private_ = { place: { screen: 1, desktop: 1, order: 'P1' }, details: { folder: '/home/ana/dev' } }
    const mine = { ...private_, project: ORCHARD }
    applyReport(db, ana, report({ seq: 1, sessions: [s('a', mine), s('b', mine)], machine: machine(1) }), t0)
    applyReport(db, ana, report({ seq: 2, sessions: [s('b', mine)], ended: [{ id: 'a', how: 'crashed', at }] }), t0)
    applyReport(db, ana, report({ seq: 3, scope: 'work', sessions: [s('b', { project: ORCHARD })] }), t0)
    expect(reporterRow(db)).toMatchObject({ machine: null, machine_json: null })
    for (const id of ['a', 'b']) expect(body(db, id)).toEqual({ kind: 'interactive', summary: 'notes' })
  })

  test('a work report takes what is private away, crashed sessions too', () => {
    const { db, ana, marko } = setUp()
    const sessions = [s('loose'), s('private', { project: 'addr:0123abc' }), s('team', { project: ORCHARD })]
    const ended = sessions.map(x => ({ id: x.id, how: 'crashed' as const, at }))
    for (const person of [ana, marko]) {
      applyReport(db, person, report({ seq: 1, sessions }), t0)
      applyReport(db, person, report({ seq: 2, ended }), t0)
    }
    applyReport(db, ana, report({ reporter: 'r2', seq: 1, sessions: [s('other')] }), t0)
    applyReport(db, ana, report({ seq: 3, scope: 'work' }), t0)
    const of = (person: string) => db.prepare('SELECT id FROM session WHERE person = ? ORDER BY id').all(person).map(r => r.id)
    expect(of(ana)).toEqual(['other', 'team']) // the other reporter's session is its own affair
    expect(of(marko)).toEqual(['loose', 'private', 'team'])
  })
})

describe('the ends of one session in one report', () => {
  const closed = { id: 'a', how: 'closed' as const, at: '2026-12-31T10:00:00Z' }
  const crashed = { id: 'a', how: 'crashed' as const, at: '2026-12-31T10:05:00Z' }
  const after = (ended: Report['ended']) => {
    const { db, ana } = setUp()
    applyReport(db, ana, report({ seq: 1, sessions: [s('a')] }), t0)
    applyReport(db, ana, report({ seq: 2, ended }), t0)
    return row(db, 'a')
  }

  test.each([[[closed, crashed]], [[crashed, closed]]])('the later crash counts: %j', (ended) => {
    expect(after(ended)).toMatchObject({ crashed: t0, since: Date.parse(crashed.at) })
  })

  test.each([0, 1])('the later closing counts', (order) => {
    const ends = [{ ...crashed, at: closed.at }, { ...closed, at: crashed.at }]
    expect(after(order ? ends.reverse() : ends)).toBeUndefined()
  })

  test.each([0, 1])('of two at the same time the crash counts', (order) => {
    const ends = [closed, { ...crashed, at: closed.at }]
    expect(after(order ? ends.reverse() : ends)).toMatchObject({ crashed: t0 })
  })
})

describe('names', () => {
  const command = { name: '\u0007', works: true, startedAt: at }
  test.each<[string, Parts]>([
    ['machine.name', { machine: { ...machine(), name: '\u0007' } }],
    ['machine.container.name', { machine: { ...machine(), container: { name: ' \u0000 ' } } }],
    ['projects[0].name', { projects: [{ id: ORCHARD, name: '\n' }] }],
    ['sessions[1].command.name', { sessions: [s('b'), s('a', { command })] }],
  ])('%s that is empty after cleaning gives 400 and changes nothing', (field, parts) => {
    const { db, ana } = setUp()
    expect(() => applyReport(db, ana, report({ gitName: 'Ana', ...parts }), t0))
      .toThrow(expect.objectContaining({ statusCode: 400, message: `${field} is empty`, field }))
    expect(db.prepare('SELECT count(*) AS n FROM reporter').get()!.n).toBe(0)
    expect(gitName(db, ana)).toBeNull()
  })

  test('a summary of which nothing is left is stored empty', () => {
    const { db, ana } = setUp()
    applyReport(db, ana, report({ sessions: [s('a', { summary: '\u0007' })] }), t0)
    expect(body(db, 'a').summary).toBe('')
  })
})

describe('the limits of one person', () => {
  const many = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => s(`${prefix}-${i}`))

  test('a report that would bring them above 1,000 sessions gives 400 and changes nothing', () => {
    const { db, ana, marko } = setUp()
    for (let r = 0; r < 5; r++) applyReport(db, ana, report({ reporter: `r${r}`, sessions: many(`r${r}`, 200) }), t0)
    expect(() => applyReport(db, ana, report({ reporter: 'r5', gitName: 'Ana', sessions: many('r5', 1) }), t0))
      .toThrow(expect.objectContaining({ statusCode: 400, message: 'There are more than 1000 sessions' }))
    expect(rows(db)).toHaveLength(1000)
    expect(db.prepare('SELECT count(*) AS n FROM reporter').get()!.n).toBe(5)
    expect(gitName(db, ana)).toBeNull()
    // Who is at the limit can still change what runs, and another person has their own.
    applyReport(db, ana, report({ reporter: 'r0', seq: 2, sessions: many('new', 200) }), t0)
    applyReport(db, marko, report({ sessions: many('m', 1) }), t0)
    expect(rows(db)).toHaveLength(1001)
  })

  test('a new reporter cuts those without sessions to the 100 heard from last', () => {
    const { db, ana, marko } = setUp()
    applyReport(db, marko, report({ reporter: 'marko' }), t0 - 1)
    applyReport(db, ana, report({ reporter: 'busy', sessions: [s('a')] }), t0 - 1)
    for (let i = 0; i < 101; i++) applyReport(db, ana, report({ reporter: `r${i}` }), t0 + i)
    const left = db.prepare('SELECT id FROM reporter WHERE person = ?').all(ana).map(r => r.id)
    expect(left).toHaveLength(101)
    expect(left).toContain('busy')
    expect(left).toContain('r1')
    expect(left).not.toContain('r0')
    expect(db.prepare('SELECT count(*) AS n FROM reporter WHERE person = ?').get(marko)!.n).toBe(1)
  })
})

test('the cut leaves the row that knows a machine, as long as others report that machine', () => {
  const { db, ana } = setUp()
  const inside = (name: string) => ({ ...machine(1), name, container: { name: 'one' } })
  const left = () => db.prepare('SELECT id FROM reporter').all().map(r => r.id)
  applyReport(db, ana, report({ reporter: 'older', machine: machine(1) }), t0 - 3)
  applyReport(db, ana, report({ reporter: 'itself', machine: machine(1) }), t0 - 2)
  applyReport(db, ana, report({ reporter: 'alone', machine: { ...machine(1), name: 'mini' } }), t0 - 1)
  for (let i = 0; i < 101; i++) applyReport(db, ana, report({ reporter: `r${i}`, machine: inside('workstation') }), t0 + i)
  expect(left()).toHaveLength(101)
  expect(left()).toContain('itself')
  for (const gone of ['older', 'alone', 'r0']) expect(left()).not.toContain(gone)
  // Where nobody has reported the machine for the days that a silent one stays, the row goes like any other.
  for (let i = 0; i < 101; i++) applyReport(db, ana, report({ reporter: `n${i}` }), t0 + 4 * 24 * 3_600_000 + i)
  expect(left()).toHaveLength(100)
  expect(left()).not.toContain('itself')
})

test('an address keeps up to 300 characters, so that it still leads where it did', () => {
  const long = `https://example.com/\u0007${'a'.repeat(300)}`
  const whole = `https://example.com/${'a'.repeat(280)}`
  expect(cleaned({ address: long, servers: [long], name: long }))
    .toEqual({ address: whole, servers: [whole], name: whole.slice(0, 200) })
})

describe('the report route', () => {
  async function server() {
    const db = memoryDb()
    const ana = addPerson(db)
    const { app } = await startApp({ db, now: () => t0 })
    const { key } = createKey(db, ana, 'workstation', t0)
    const send = (payload: object) => post(app, '/api/v1/report', payload, { authorization: `Bearer ${key}` })
    return { app, db, send }
  }
  const good = (parts: Parts = {}) => report({ reporter: R1, ...parts })

  test('stores a report and answers with the projects', async () => {
    const { db, send } = await server()
    const res = await send(good({ sessions: [s('a', { project: ORCHARD })], projects: [{ id: ORCHARD, name: 'Orchard', key: 'wbp_key' }] }))
    expect([res.statusCode, res.json()]).toEqual([200, { ok: true, projects: [{ id: ORCHARD, status: 'member' }] }])
    expect(ids(db)).toEqual(['a'])
    expect((await send(good({ seq: 0 }))).json()).toMatchObject({ ok: true, stale: true })
  })

  test('refuses what isAllowed refuses, and changes nothing', async () => {
    const { db, send } = await server()
    await send(good({ sessions: [s('a')] }))
    const many = Array.from({ length: 201 }, (_, i) => s(`s${i}`))
    for (const [bad, field, error] of [
      [good({ seq: 2, scope: 'work', machine: machine() }), 'machine', 'machine is not allowed with scope work'],
      [good({ seq: 2, sessions: [s('b', { project: ORCHARD })] }), 'sessions[0].project',
        'sessions[0].project has to be the id of an entry in projects'],
      [good({ seq: 2, sessions: many }), 'sessions', 'sessions has to be a list of at most 200 entries'],
      [{ ...good({ seq: 2 }), extra: 1 }, 'extra', 'extra is a field that the format does not have'],
      [[good({ seq: 2 })], undefined, 'The report has to be an object'],
    ] as const) {
      const res = await send(bad)
      expect([res.statusCode, res.json()]).toEqual([400, { error, field }])
    }
    const newer = await send({ ...good({ seq: 2 }), v: 2, extra: 1 })
    expect([newer.statusCode, newer.json()]).toEqual(
      [400, { error: 'This server does not know version 2 of the report', field: 'v', versions: [1] }])
    expect((await send(good({ seq: 2, sessions: [s('b', { since: '2026-13-45T99:99:99Z' })] }))).statusCode).toBe(400)
    expect(ids(db)).toEqual(['a'])
    expect(reporterRow(db, R1).seq).toBe(1)
  })

  test('refuses numbers that are too large, and ids that are not plain, and changes nothing', async () => {
    const { db, send } = await server()
    await send(good({ sessions: [s('a')] }))
    for (const value of [2 ** 53, 1e300]) {
      for (const bad of [
        good({ seq: value }),
        good({ seq: 2, machine: { ...machine(), cores: value } }),
        good({ seq: 2, sessions: [s('a', { details: { costUsd: value } })] }),
      ]) expect((await send(bad)).statusCode, `${value}`).toBe(400)
    }
    for (const id of ['a b', 'a\u0001', 'a\ud800'])
      expect((await send(good({ seq: 2, sessions: [s(id)] }))).statusCode, JSON.stringify(id)).toBe(400)
    expect(ids(db)).toEqual(['a'])
    expect(reporterRow(db, R1).seq).toBe(1)
  })

  test('refuses more than 1 MB', async () => {
    const { db, send } = await server()
    const res = await send(good({ gitName: 'x'.repeat(1024 * 1024) }))
    expect([res.statusCode, res.json()]).toEqual([413, { error: 'The request is too large' }])
    expect(db.prepare('SELECT count(*) AS n FROM reporter').get()!.n).toBe(0)
  })
})

test('clean takes out control characters and cuts, between whole characters', () => {
  expect(clean('a\u0000b\u007f\u009fc')).toBe('abc')
  expect(clean('one\r\ntwo\tthree')).toBe('one two three')
  expect(clean('🌳'.repeat(3), 2)).toBe('🌳🌳')
  expect(clean('a'.repeat(300))).toHaveLength(200)
  expect(clean('a\ud800b')).toBe('a\ufffdb')
})

test('a name of a person and a Git name keep no mark that turns the direction of what follows it', () => {
  const marks = '\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069'
  expect(nameFrom(`An${marks}a`)).toBe('Ana')
  expect(() => nameFrom(marks)).toThrow('The name is missing')
  expect(textOrNull(`${marks} Marko\u0007 `)).toBe('Marko')
})
