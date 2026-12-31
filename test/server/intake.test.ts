import { describe, expect, test } from 'vitest'
import type { Report, ReportedSession } from '../../contract/report.ts'
import type { Db } from '../../server/db.ts'
import { applyReport, clean } from '../../server/intake.ts'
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
      report({ sessions: [session], projects: [{ id: ORCHARD, name: 'Orchard' }], machine: machine(58) }), t0)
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
    expect(JSON.parse(reporter.machine_json as string)).toEqual(machine(58))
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
    const id = `a\u0001${'i'.repeat(250)}`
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

  test('with a time that cannot be read gives 400 and changes nothing', () => {
    const { db, ana } = setUp()
    const bad = '2026-13-45T99:99:99Z'
    const command = { name: 'design', works: true, startedAt: at }
    for (const parts of [
      { sessions: [s('a', { since: bad })] }, { sessions: [s('a', { startedAt: bad })] },
      { sessions: [s('a', { command: { ...command, startedAt: bad } })] },
      { sessions: [s('a', { command: { ...command, endedAt: bad } })] },
      { sessions: [s('a', { details: { limits: [{ name: '5 h', percent: 1, resetsAt: bad }] } })] },
      { ended: [{ id: 'a', how: 'closed' as const, at: bad }] },
    ]) expect(() => applyReport(db, ana, report(parts), t0)).toThrow('The report has a time that cannot be read')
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
    expect(JSON.parse(reporterRow(db).machine_json as string)).toEqual(machine(58))

    applyReport(db, ana, report({ seq: 4, bye: true, machine: machine() }), t0 + 2)
    expect(JSON.parse(reporterRow(db).machine_json as string)).toEqual(machine(58))
    applyReport(db, ana, report({ seq: 5, machine: machine() }), t0 + 3)
    expect(JSON.parse(reporterRow(db).machine_json as string)).toEqual(machine())
    expect(reporterRow(db).bye).toBeNull()
  })

  test('a reporter that changes to work leaves no machine and no details behind', () => {
    const { db, ana } = setUp()
    const private_ = { place: { screen: 1, desktop: 1, order: 'P1' }, details: { folder: '/home/ana/dev' } }
    applyReport(db, ana, report({ seq: 1, sessions: [s('a', private_), s('b', private_)], machine: machine(1) }), t0)
    applyReport(db, ana, report({ seq: 2, sessions: [s('b', private_)], ended: [{ id: 'a', how: 'crashed', at }] }), t0)
    applyReport(db, ana, report({ seq: 3, scope: 'work', sessions: [s('b')] }), t0)
    expect(reporterRow(db)).toMatchObject({ machine: null, machine_json: null })
    for (const id of ['a', 'b']) expect(body(db, id)).toEqual({ kind: 'interactive', summary: 'notes' })
  })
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
    const res = await send(good({ sessions: [s('a', { project: ORCHARD })], projects: [{ id: ORCHARD, name: 'Orchard' }] }))
    expect([res.statusCode, res.json()]).toEqual([200, { ok: true, projects: [{ id: ORCHARD, status: 'member' }] }])
    expect(ids(db)).toEqual(['a'])
    expect((await send(good({ seq: 0 }))).json()).toMatchObject({ ok: true, stale: true })
  })

  test('refuses what isAllowed refuses, and changes nothing', async () => {
    const { db, send } = await server()
    await send(good({ sessions: [s('a')] }))
    const many = Array.from({ length: 201 }, (_, i) => s(`s${i}`))
    for (const bad of [
      good({ seq: 2, scope: 'work', machine: machine() }),
      good({ seq: 2, sessions: [s('b', { project: ORCHARD })] }),
      good({ seq: 2, sessions: many }),
      { ...good({ seq: 2 }), extra: 1 },
      [good({ seq: 2 })],
    ]) {
      const res = await send(bad)
      expect([res.statusCode, res.json()]).toEqual([400, { error: 'The report is not valid' }])
    }
    expect((await send(good({ seq: 2, sessions: [s('b', { since: '2026-13-45T99:99:99Z' })] }))).statusCode).toBe(400)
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
