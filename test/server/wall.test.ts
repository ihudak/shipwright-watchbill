import { randomUUID } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { describe, expect, test } from 'vitest'
import type { Report, ReportedSession } from '../../contract/report.ts'
import type { Db } from '../../server/db.ts'
import { applyReport } from '../../server/intake.ts'
import { createKey } from '../../server/keys.ts'
import { createInvitation, createReset, setGreyDays, setTeam } from '../../server/people.ts'
import { resolveProject, setStatus } from '../../server/projects.ts'
import { everyMinute } from '../../server/events.ts'
import { cleanUp, readWall, turnedSilent, type Wall } from '../../server/wall.ts'
import { addPerson, memoryDb, post, signedIn, startApp } from '../helpers.ts'

const t0 = Date.parse('2026-12-31T10:00:00Z')
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const P = '3f2b8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b10'
const KEY = 'wbp_example-orchard'
const iso = (ms: number) => new Date(ms).toISOString()

const session = (id: string, more: Partial<ReportedSession> = {}): ReportedSession => ({
  id, kind: 'interactive', state: 'working', since: iso(t0 - HOUR), startedAt: iso(t0 - 2 * HOUR), summary: id, ...more,
})

type Machine = NonNullable<Report['machine']>
const machine = (name: string, more: Partial<Machine> = {}): Machine =>
  ({ name, os: 'Linux', arch: 'x86_64', cores: 8, memoryBytes: 32e9, ...more })
const load = (seenFrom: 'host' | 'vm', cpu: number, sessionsMemoryBytes?: number) =>
  ({ cpu, memory: 40, disk: 50, seenFrom, sessionsMemoryBytes })

let seq = 0
const report = (reporter: string, more: Partial<Report> = {}, bye?: true): Report => ({
  v: 1, reporter: { id: reporter, seq: ++seq, version: '1', scope: 'everything', bye },
  machine: machine('workstation'), projects: [], sessions: [], ended: [], ...more,
})
const crash = (id: string, at: number): Report['ended'] => [{ id, how: 'crashed', at: iso(at) }]

function setUp() {
  const db = memoryDb()
  const ana = addPerson(db, 'Ana')
  const marko = addPerson(db, 'Marko')
  const send = (person: string, r: Report, now = t0) => applyReport(db, person, r, now)
  // The server started long ago, unless a test says otherwise.
  const wall = (viewer: string, now = t0, startedAt = t0 - DAY) => readWall(db, viewer, now, startedAt)
  return { db, ana, marko, send, wall }
}

// Ana and Marko are both in Orchard. Ana has one session of it.
function team() {
  const s = setUp()
  const ref = { id: P, name: 'Orchard', key: KEY }
  s.send(s.ana, report('r1', { projects: [ref], sessions: [session('a', { project: P, state: 'needs-you', reason: 'why' })] }))
  resolveProject(s.db, s.marko, ref, t0)
  return { ...s, ref }
}

const ids = (w: { sessions: { id: string }[] }) => w.sessions.map(s => s.id)
const count = (db: Db, table: string) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n

describe('time', () => {
  test('after 120 seconds a session is as reported, after 121 there is no signal since the last word', () => {
    const { ana, send, wall } = setUp()
    send(ana, report('r1', { sessions: [session('a', { state: 'needs-you', reason: 'why' })] }))
    expect(wall(ana, t0 + 120_000).sessions[0]).toMatchObject(
      { state: 'needs-you', reason: 'why', since: iso(t0 - HOUR), lastSeen: iso(t0), canDismiss: false })
    const silent = wall(ana, t0 + 121_000).sessions[0]!
    expect(silent).toMatchObject({ state: 'no-signal', since: iso(t0), lastSeen: iso(t0), canDismiss: true })
    expect(silent).not.toHaveProperty('reason') // of a state that is not known to hold
  })

  test('nothing is silent before 120 seconds after the start of the server', () => {
    const { ana, send, wall } = setUp()
    send(ana, report('r1', { sessions: [session('a')] }))
    const started = t0 + HOUR
    expect(wall(ana, started + 120_000, started).sessions[0]!.state).toBe('working')
    expect(wall(ana, started + 120_000, started).machines[0]!.signal).toBe('live')
    expect(wall(ana, started + 121_000, started).sessions[0]).toMatchObject({ state: 'no-signal', since: iso(t0) })
  })

  test('a colleague sees silence as no signal too, since the last word', () => {
    const { marko, wall } = team()
    const s = wall(marko, t0 + 121_000).sessions[0]!
    expect(s).toMatchObject({ state: 'no-signal', since: iso(t0), canDismiss: false, mine: false })
  })

  test('a crashed session stays stopped while its reporter is silent', () => {
    const { ana, marko, send, wall } = team()
    send(ana, report('r1', { ended: crash('a', t0) }), t0)
    for (const now of [t0, t0 + HOUR]) {
      expect(wall(ana, now).sessions[0]).toMatchObject(
        { state: 'stopped', reason: 'ended unexpectedly', since: iso(t0), canDismiss: true })
      expect(wall(marko, now).sessions[0]).toMatchObject({ state: 'stopped', canDismiss: false })
      expect(wall(marko, now).sessions[0]).not.toHaveProperty('reason')
    }
  })

  test('cleanUp removes a crashed session after 24 hours', () => {
    const { db, ana, send } = setUp()
    send(ana, report('r1', { sessions: [session('a')] }))
    send(ana, report('r1', { ended: crash('a', t0) }))
    expect(cleanUp(db, t0 + DAY)).toBe(false)
    expect(count(db, 'session')).toBe(1)
    send(ana, report('r1'), t0 + DAY) // the reporter lives
    expect(cleanUp(db, t0 + DAY + 1)).toBe(true)
    expect(count(db, 'session')).toBe(0)
    expect(count(db, 'reporter')).toBe(1)
  })

  test.each([3, 1])('cleanUp removes a silent session and its machine after %i days', (days) => {
    const { db, ana, send, wall } = setUp()
    if (days !== 3) setGreyDays(db, days)
    send(ana, report('r1', { sessions: [session('a')] }))
    expect(cleanUp(db, t0 + days * DAY)).toBe(false)
    expect(ids(wall(ana, t0 + days * DAY))).toEqual(['a'])
    expect(cleanUp(db, t0 + days * DAY + 1)).toBe(true)
    expect(wall(ana, t0 + days * DAY + 1)).toMatchObject({ machines: [], sessions: [] })
    expect(count(db, 'reporter')).toBe(0)
  })

  // What `watchbill connect` leaves, which tries its key with the goodbye of a reporter of its own.
  test('cleanUp removes a reporter that said goodbye after a day, where it has no session and no machine', () => {
    const { db, ana, send } = setUp()
    const none = { machine: undefined }
    send(ana, report('tried', none, true))
    send(ana, report('speaks', none))
    send(ana, report('known', {}, true))
    send(ana, report('crashed', { ...none, sessions: [session('a')] }))
    send(ana, report('crashed', { ...none, ended: crash('a', t0 + HOUR) }), t0 + HOUR)
    send(ana, report('crashed', none, true), t0 + HOUR) // its session stays for a day from the crash
    const left = () => db.prepare('SELECT id FROM reporter ORDER BY id').all().map(r => r.id)
    cleanUp(db, t0 + DAY)
    expect(left()).toEqual(['crashed', 'known', 'speaks', 'tried'])
    expect(cleanUp(db, t0 + DAY + 1)).toBe(false) // nothing of a wall went
    expect(left()).toEqual(['crashed', 'known', 'speaks'])
    cleanUp(db, t0 + DAY + HOUR + 1)
    expect(left()).toEqual(['known', 'speaks'])
  })

  test('cleanUp forgets a private project with its last session, and old sign-ins and invitations', () => {
    const { db, ana, send } = setUp()
    send(ana, report('r1', { projects: [{ id: 'addr:ab', name: 'Lantern' }], sessions: [session('a', { project: 'addr:ab' })] }))
    const signin = db.prepare('INSERT INTO signin (token, person, expires) VALUES (?, ?, ?)')
    const invite = db.prepare("INSERT INTO invitation (token, kind, email, expires) VALUES (?, 'invite', 'x@example.com', ?)")
    for (const [token, expires] of [['old', t0 - DAY - 1], ['new', t0 - DAY]] as const) {
      signin.run(token, ana, expires)
      invite.run(token, expires)
    }
    cleanUp(db, t0)
    expect(db.prepare('SELECT token FROM signin').all()).toEqual([{ token: 'new' }])
    expect(db.prepare('SELECT token FROM invitation').all()).toEqual([{ token: 'new' }])
    expect(count(db, 'private_project')).toBe(1)
    cleanUp(db, t0 + 3 * DAY + 1)
    expect(count(db, 'private_project')).toBe(0)
  })
})

describe('after a restart of the server', () => {
  // A server over one database, started at a time. Its reporter reports one session.
  async function served() {
    const db = memoryDb()
    const ana = addPerson(db, 'Ana')
    let now = t0
    let app = (await startApp({ db, now: () => now })).app
    const hear = () => applyReport(db, ana, report('r1', { sessions: [session('a')] }), now)
    hear()
    const pass = (ms: number) => { now += ms }
    const restart = async (down: number, clean = true) => {
      if (clean) await app.close()
      pass(down)
      app = (await startApp({ db, now: () => now })).app
    }
    const state = () => readWall(db, ana, now, app.startedAt).sessions[0]!.state
    const turned = () => turnedSilent(db, app.startedAt, now, app.startedAt)
    return { db, hear, pass, restart, state, turned, minute: () => everyMinute(app, app.startedAt, now) }
  }

  test.each([true, false])('who was silent for hours stays silent, after a clean stop: %s', async (clean) => {
    const s = await served()
    s.pass(3 * HOUR)
    s.minute()
    await s.restart(MINUTE, clean)
    expect(s.state()).toBe('no-signal')
    await s.restart(MINUTE)
    expect(s.state()).toBe('no-signal')
    s.hear()
    expect(s.state()).toBe('working')
  })

  test('who was silent before the stop does not turn silent once more', async () => {
    const s = await served()
    s.pass(3 * HOUR)
    s.minute()
    await s.restart(MINUTE)
    s.pass(121_000)
    expect(s.turned()).toEqual([])
  })

  test('who turns silent after the start does so once', async () => {
    const s = await served()
    await s.restart(MINUTE)
    s.pass(121_000)
    expect(s.turned()).toHaveLength(1)
  })

  test('who was heard from shortly before the stop has two minutes', async () => {
    const s = await served()
    s.pass(HOUR)
    s.hear()
    s.pass(30_000)
    await s.restart(10 * MINUTE)
    expect(s.state()).toBe('working')
    s.pass(120_000)
    expect(s.state()).toBe('working')
    s.pass(1000)
    expect(s.state()).toBe('no-signal')
  })

  test('a run that was too short to hear anybody does not count against them', async () => {
    const s = await served()
    s.pass(HOUR)
    s.hear()
    s.pass(30_000)
    await s.restart(10 * MINUTE)
    s.pass(30_000)
    await s.restart(MINUTE)
    expect(s.state()).toBe('working')
  })

  test('at a first start, with nothing known of a run before, everybody has two minutes', async () => {
    const s = await served()
    await s.restart(3 * HOUR, false)
    expect(s.state()).toBe('working')
    s.pass(121_000)
    expect(s.state()).toBe('no-signal')
  })
})

describe('a clock that is set back', () => {
  // A server that has run for three hours. Ana has three sessions of Orchard, each of its own reporter:
  // 'live' was heard of right now, 'old' three hours ago, and 'crashed' crashed now. Then the clock
  // is set back by an hour, and nobody is heard of any more.
  async function setBack({ restart = false } = {}) {
    let now = t0
    let { app, db } = await startApp({ now: () => now })
    const ana = signedIn(app, 'Ana')
    const { key } = createKey(db, ana.id, 'mini', now)
    const ref = { id: P, name: 'Orchard', key: KEY }
    const command = { name: 'design', works: true, startedAt: iso(t0) }
    const hear = (id: string, more: Partial<Report> = {}) => applyReport(db, ana.id, report(id, {
      projects: [ref], sessions: [session(id, { project: P, epic: { key: 'ORCH-1' }, command })], ...more,
    }), now)
    let last = now
    const minute = () => { everyMinute(app, last, now); last = now }
    hear('old')
    now += 3 * HOUR
    hear('live')
    hear('crashed')
    hear('crashed', { sessions: [], ended: crash('crashed', now) })
    minute()
    if (restart) await app.close()
    now -= HOUR
    if (restart) app = (await startApp({ db, now: () => now })).app
    else minute()
    const back = now
    return {
      db, ana, minute, back, at: (ms: number) => { now = back + ms },
      states: async () => Object.fromEntries(((await app.inject({ url: '/api/v1/wall', headers: { cookie: ana.cookie } }))
        .json() as Wall).sessions.map(s => [s.id, s.state])),
      others: async () => Object.fromEntries((await post(app, '/api/v1/epic-check',
        { v: 1, scope: 'everything', project: ref, key: 'ORCH-1', sessionId: 'asking' }, { authorization: `Bearer ${key}` }))
        .json().others.map((o: { lastSeen: string; kind: string }) => [o.lastSeen, o.kind])),
    }
  }

  test.each([false, true])('gives who was heard of two minutes, and nobody more, also where the server was off: %s', async (restart) => {
    const s = await setBack({ restart })
    s.at(2 * MINUTE)
    expect(await s.states()).toEqual({ old: 'no-signal', live: 'working', crashed: 'stopped' })
    expect(await s.others()).toEqual({ [iso(t0)]: 'silent', [iso(s.back)]: 'running' })
    s.at(2 * MINUTE + 1)
    expect(await s.states()).toEqual({ old: 'no-signal', live: 'no-signal', crashed: 'stopped' })
    expect(await s.others()).toEqual({ [iso(t0)]: 'silent', [iso(s.back)]: 'silent' })
  })

  test('a crashed session goes a day later all the same', async () => {
    const s = await setBack()
    s.at(DAY)
    s.minute()
    expect(await s.states()).toHaveProperty('crashed')
    s.at(DAY + 1)
    s.minute()
    expect(await s.states()).not.toHaveProperty('crashed')
  })

  test('the time when the server was last at work does not lie ahead', async () => {
    const s = await setBack()
    expect(s.db.prepare("SELECT value FROM setting WHERE name = 'alive'").get()!.value).toBe(String(s.back))
  })

  test('no sign-in and no link lasts longer than a new one', async () => {
    const { app, db } = await startApp({ now: () => t0 })
    const ana = signedIn(app, { name: 'Ana', admin: true })
    setTeam(db, true)
    createInvitation(db, { email: 'marko@example.com', name: null }, ana.id, t0)
    createReset(db, ana.id, null, t0)
    const ends = () => [
      db.prepare('SELECT expires FROM signin').get()!.expires,
      ...db.prepare('SELECT expires FROM invitation ORDER BY kind').all().map(row => row.expires),
    ]
    expect(ends()).toEqual([t0 + 30 * DAY, t0 + 7 * DAY, t0 + DAY])
    everyMinute(app, t0, t0 + MINUTE)
    expect(ends()).toEqual([t0 + 30 * DAY, t0 + 7 * DAY, t0 + DAY])
    const back = t0 - 365 * DAY
    everyMinute(app, t0 + MINUTE, back)
    expect(ends()).toEqual([back + 30 * DAY, back + 7 * DAY, back + DAY])
  })
})

describe('dismissing', () => {
  async function served() {
    let now = t0
    const { app, db } = await startApp({ now: () => now })
    const ana = signedIn(app, 'Ana')
    const marko = signedIn(app, 'Marko')
    const ref = { id: P, name: 'Orchard', key: KEY }
    const send = (more: Partial<Report>) => applyReport(db, ana.id, report('r1', more), now)
    send({ projects: [ref], sessions: [session('a', { project: P })] })
    resolveProject(db, marko.id, ref, now)
    const dismiss = async (who: { cookie: string }, id = 'a') => {
      const res = await post(app, `/api/v1/sessions/${id}/dismiss`, undefined, { cookie: who.cookie })
      return [res.statusCode, res.json()]
    }
    const seen = async (who: { cookie: string }) =>
      ids((await app.inject({ url: '/api/v1/wall', headers: { cookie: who.cookie } })).json())
    return { app, db, ana, marko, send, dismiss, seen, later: (ms: number) => { now += ms }, ref }
  }
  const NOT_THERE = [404, { error: 'This session is not there' }]

  test('a working session cannot be dismissed', async () => {
    const { ana, dismiss } = await served()
    expect(await dismiss(ana)).toEqual([409, { error: 'This session still runs. It cannot be dismissed' }])
  })

  test('another\'s, an unknown and an unseen session are answered alike', async () => {
    const { app, marko, dismiss, later } = await served()
    const eve = signedIn(app, 'Eve')
    later(121_000 + DAY)
    expect(await dismiss(marko)).toEqual(NOT_THERE) // seen, but not his
    expect(await dismiss(eve)).toEqual(NOT_THERE) // not seen
    expect(await dismiss(marko, 'nothing')).toEqual(NOT_THERE)
  })

  test('needs a sign-in, from this site', async () => {
    const { app, ana } = await served()
    expect((await post(app, '/api/v1/sessions/a/dismiss')).statusCode).toBe(401)
    expect((await app.inject({ url: '/api/v1/wall' })).statusCode).toBe(401)
    expect((await post(app, '/api/v1/sessions/a/dismiss', undefined,
      { cookie: ana.cookie, origin: 'https://evil.example.com' })).statusCode).toBe(403)
  })

  test('a silent one goes for everybody, and comes back with its reporter\'s next report', async () => {
    const { ana, marko, send, dismiss, seen, later, ref } = await served()
    later(2 * MINUTE + 1000)
    expect(await dismiss(ana)).toEqual([200, { ok: true }])
    expect([await seen(ana), await seen(marko)]).toEqual([[], []])
    expect(await dismiss(ana)).toEqual(NOT_THERE)
    send({ projects: [ref], sessions: [session('a', { project: P })] })
    expect([await seen(ana), await seen(marko)]).toEqual([['a'], ['a']])
  })

  test('a crashed one stays away', async () => {
    const { ana, send, dismiss, seen } = await served()
    send({ ended: crash('a', t0) })
    expect(await dismiss(ana)).toEqual([200, { ok: true }])
    send({ ended: crash('a', t0) })
    expect(await seen(ana)).toEqual([])
  })
})

describe('what is on the wall', () => {
  test('the form of a session and of a project', () => {
    const { db, ana, marko, send, wall, ref } = team()
    db.prepare("UPDATE person SET picture = 'https://example.com/ana.png' WHERE id = ?").run(ana)
    const more = {
      project: P, epic: { key: 'ORCH-1', title: 'Lists' }, place: { screen: 1, desktop: 2, order: 'P1' },
      command: { name: 'design', works: true, startedAt: iso(t0) }, details: { folder: '/x' },
    }
    send(ana, report('r1', {
      machine: machine('workstation', { container: { name: 'orchard-1', version: '1', mode: 'open', cpus: 4, memoryBytes: 8e9 } }),
      projects: [{ ...ref, servers: ['https://home.example.com'] }], sessions: [session('a', { ...more, kind: 'background' })],
    }))
    const mine = wall(ana)
    const card = mine.machines[0]!.id
    const common = {
      id: 'a', person: { id: ana, name: 'Ana', picture: 'https://example.com/ana.png' }, state: 'working',
      since: iso(t0 - HOUR), startedAt: iso(t0 - 2 * HOUR), lastSeen: iso(t0), summary: 'a', project: P,
      epic: more.epic, command: more.command,
    }
    expect(mine.now).toBe(iso(t0))
    expect(mine.sessions).toStrictEqual([{
      ...common, mine: true, canDismiss: false, machine: card, kind: 'background',
      container: { name: 'orchard-1', version: '1', mode: 'open', cpus: 4, memoryBytes: 8e9 }, place: more.place,
      details: more.details,
    }])
    expect(mine.projects).toEqual([{ id: P, name: 'Orchard', servers: ['https://home.example.com'] }])
    const theirs = wall(marko)
    expect(theirs.sessions).toStrictEqual([{ ...common, mine: false, canDismiss: false }])
    expect(theirs.projects).toStrictEqual([{ id: P, name: 'Orchard' }])
    expect(theirs.machines).toEqual([])
  })

  test('a project that the viewer has no name for stands under its id', () => {
    const { db, send, wall } = setUp()
    const admin = addPerson(db, 'Admin')
    db.prepare('UPDATE person SET admin = 1 WHERE id = ?').run(admin)
    // Admin sees the project, in which nobody who is in has reported a name, and a session of their own.
    const other = 'bbbbbbbb-6d4e-4f0a-9b7c-2e5a1d8c4b10'
    send(admin, report('r1', { projects: [{ id: P, name: 'Orchard' }], sessions: [session('mine', { project: P })] }))
    send(admin, report('r2', { projects: [{ id: other, name: 'Bookstore' }] }))
    db.prepare('UPDATE member SET name = NULL WHERE project = ?').run(P)
    db.prepare('UPDATE member SET name = NULL WHERE project = ?').run(other)
    expect(wall(admin).projects).toEqual([{ id: P, name: P }])
  })

  test('who waits sees their own session, and their own name for the project', () => {
    const { db, marko, send, wall } = team()
    send(marko, report('m1', { projects: [{ id: P, name: 'Theirs' }], sessions: [session('m', { project: P })] }))
    setStatus(db, P, marko, 'removed', { by: marko })
    expect(ids(wall(marko))).toEqual(['m'])
    expect(wall(marko).projects).toEqual([{ id: P, name: 'Theirs' }])
  })
})

describe('machines', () => {
  test('one card for one name of a person, in any case, and none shared by two people', () => {
    const { ana, marko, send, wall } = setUp()
    send(ana, report('r1', { machine: machine('Workstation'), sessions: [session('a')] }))
    send(ana, report('r2', { machine: machine('workstation'), sessions: [session('b')] }))
    send(marko, report('r3', { sessions: [session('c')] }))
    const [mine, theirs] = [wall(ana), wall(marko)]
    expect(mine.machines).toHaveLength(1)
    expect(mine.sessions.map(s => s.machine)).toEqual([mine.machines[0]!.id, mine.machines[0]!.id])
    expect(theirs.machines).toHaveLength(1)
    expect(theirs.machines[0]!.id).not.toBe(mine.machines[0]!.id)
    expect(mine.machines[0]!.id).toMatch(/^[0-9a-f]{16,}$/)
  })

  test('containers alone make one card, with the values of the newest', () => {
    const { ana, send, wall } = setUp()
    send(ana, report('r1', { machine: machine('mini', { cores: 4, container: { name: 'one' } }) }), t0)
    send(ana, report('r2', { machine: machine('mini', { cores: 6, container: { name: 'two' } }) }), t0 + 1000)
    expect(wall(ana, t0 + 1000).machines).toMatchObject([{ name: 'mini', cores: 6, signal: 'live', lastSeen: iso(t0 + 1000) }])
  })

  test('the load and the values come from the host, else from the virtual machine', () => {
    const { ana, send, wall } = setUp()
    send(ana, report('r1', { machine: machine('macbook', { os: 'macOS', cores: 12, load: load('host', 10) }) }), t0)
    send(ana, report('r2', { machine: machine('macbook', { os: 'Linux', cores: 4, load: load('vm', 20) }) }), t0 + 1000)
    expect(wall(ana, t0 + 1000).machines[0]).toMatchObject(
      { os: 'macOS', cores: 12, load: { cpu: 10, seenFrom: 'host' }, loadAt: iso(t0) })
    send(ana, report('r3', { machine: machine('mini', { load: load('vm', 30) }) }), t0)
    send(ana, report('r4', { machine: machine('mini', { load: load('vm', 35) }) }), t0 + 1000)
    expect(wall(ana, t0 + 1000).machines[1]).toMatchObject({ load: { cpu: 35, seenFrom: 'vm' }, loadAt: iso(t0 + 1000) })
  })

  // A container names its own system, and the machine's memory and processors. It is heard from later
  // than the machine, as its reporters come last.
  const itself = { os: 'openSUSE Tumbleweed', cores: 16, memoryBytes: 125e9, diskBytes: 2e12 }
  const inside = (name: string, cpu: number, more: Partial<Machine> = {}) => machine('Homeserver',
    { os: 'Ubuntu 24.04', cores: 4, memoryBytes: 120e9, diskBytes: 1e12, load: load('host', cpu), container: { name }, ...more })

  const own = { cores: 4, memoryBytes: 120e9, diskBytes: 1e12 } // the sizes that inside() says
  const { os, ...sizes } = itself

  test('the load and what it is a part of come from one reporter: the machine itself, else the one heard last', () => {
    const { ana, send, wall } = setUp()
    const host = machine('homeserver', { ...itself, load: load('host', 10) })
    const card = (now: number) => wall(ana, now).machines[0]!
    send(ana, report('r1', { machine: host }), t0)
    send(ana, report('r2', { machine: inside('one', 20), sessions: [session('a')] }), t0 + 1000)
    const head = { name: 'homeserver', os, arch: 'x86_64', cores: 16, memoryBytes: 125e9 }
    expect(card(t0 + 1000)).toMatchObject({ ...head, load: { cpu: 10 }, loadOf: sizes, loadAt: iso(t0) })
    // After two minutes without a word of it, and after its goodbye, the containers speak for the load alone.
    send(ana, report('r2', { machine: inside('one', 30), sessions: [session('a')] }), t0 + 2 * MINUTE)
    expect(card(t0 + 2 * MINUTE)).toMatchObject({ ...head, load: { cpu: 10 }, loadOf: sizes })
    expect(card(t0 + 2 * MINUTE + 1)).toMatchObject({ ...head, load: { cpu: 30 }, loadOf: own, loadAt: iso(t0 + 2 * MINUTE) })
    send(ana, report('r1', { machine: host }), t0 + 3 * MINUTE)
    expect(card(t0 + 3 * MINUTE)).toMatchObject({ ...head, load: { cpu: 10 }, loadOf: sizes })
    send(ana, report('r1', { machine: undefined }, true), t0 + 3 * MINUTE + 1)
    expect(card(t0 + 3 * MINUTE + 1)).toMatchObject({ ...head, load: { cpu: 30 }, loadOf: own, signal: 'live' })
  })

  test('without the size of its disk, a load does not borrow that of another reporter', () => {
    const { ana, send, wall } = setUp()
    send(ana, report('r1', { machine: machine('homeserver', { ...itself, load: load('host', 10) }) }), t0)
    send(ana, report('r1', { machine: undefined }, true), t0 + 1000)
    send(ana, report('r2', { machine: inside('one', 20, { diskBytes: undefined }) }), t0 + 2000)
    expect(wall(ana, t0 + 2000).machines[0]!.loadOf).toStrictEqual({ cores: 4, memoryBytes: 120e9 })
  })

  test('a machine itself that does not know its load yet leaves it to a container', () => {
    const { ana, send, wall } = setUp()
    send(ana, report('r2', { machine: inside('one', 20) }), t0)
    send(ana, report('r1', { machine: machine('homeserver', itself) }), t0 + 1000)
    expect(wall(ana, t0 + 1000).machines[0]).toMatchObject({ os, load: { cpu: 20 }, loadOf: own })
  })

  test('where only containers report, what a machine is comes from the one heard last', () => {
    const { ana, send, wall } = setUp()
    send(ana, report('r1', { machine: inside('one', 20) }), t0)
    send(ana, report('r2', { machine: inside('two', 30, { os: 'Debian 13', diskBytes: undefined }) }), t0 + 1000)
    expect(wall(ana, t0 + 1000).machines).toMatchObject([{ name: 'Homeserver', os: 'Debian 13', cores: 4, load: { cpu: 30 } }])
  })

  test('the sweep keeps what is known of a machine as long as its containers report', () => {
    const { db, ana, marko, send, wall } = setUp()
    for (const [id, os] of [['r0', 'older'], ['r1', itself.os]] as const)
      send(ana, report(id, { machine: machine('homeserver', { ...itself, os, load: load('host', 10) }) }), id === 'r0' ? t0 - 1000 : t0)
    send(marko, report('r1', { machine: machine('homeserver') }), t0) // of somebody else, where nobody is left
    const late = t0 + 3 * DAY + 1
    send(ana, report('r2', { machine: inside('one', 20), sessions: [session('a')] }), late)
    expect(cleanUp(db, late)).toBe(true)
    expect(count(db, 'reporter')).toBe(2) // the last one on the machine itself, and the container
    expect(wall(ana, late).machines).toMatchObject([{ os: itself.os, cores: 16, load: { cpu: 20 }, loadOf: own, signal: 'live' }])
    expect(cleanUp(db, late)).toBe(false) // and nothing is told again each minute
    // When the containers have said goodbye, nobody waits for a word of the machine itself.
    send(ana, report('r2', { machine: undefined }, true), late + 1000)
    expect(wall(ana, late + HOUR).machines).toMatchObject([{ os: itself.os, signal: 'no-sessions' }])
    expect(cleanUp(db, late + 1001 + 3 * DAY)).toBe(true)
    expect(count(db, 'reporter')).toBe(0)
  })

  test('the load of a silent host gives way to that of a live virtual machine', () => {
    const { ana, send, wall } = setUp()
    send(ana, report('r1', { machine: machine('macbook', { load: load('host', 10) }) }), t0)
    send(ana, report('r2', { machine: machine('macbook', { load: load('vm', 20) }) }), t0 + HOUR)
    expect(wall(ana, t0 + HOUR).machines[0]!.load).toMatchObject({ cpu: 20 })
  })

  test('memory and sessions of the live reporters are added up', () => {
    const { ana, send, wall } = setUp()
    const half = (cpu: number) => machine('mini', { memoryBytes: 100e9, load: load('host', cpu, 10e9) })
    send(ana, report('r1', { machine: half(1), sessions: [session('a'), session('b')] }))
    send(ana, report('r2', { machine: half(2), sessions: [session('c'), session('d')] }))
    const card = wall(ana).machines[0]!
    expect(card.load!.sessionsMemoryBytes).toBe(20e9)
    // 40 of 100 GB are used, 4 sessions take 5 GB each, so 7 more fit: that is room for more.
    expect(card.verdict).toEqual({ level: 'good', text: 'Room for more' })
    send(ana, report('r2', { machine: half(2), sessions: [] }), t0)
    // 2 sessions of 10 GB each: 3 more.
    expect(wall(ana).machines[0]!.verdict).toEqual({ level: 'good', text: 'Room for 3 more' })
  })

  test('the room is worked out from the sessions whose memory is known alone', () => {
    const { ana, send, wall } = setUp()
    const mini = (known?: number) => machine('mini', { memoryBytes: 100e9, load: load('host', 1, known) })
    send(ana, report('r1', { machine: mini(10e9), sessions: [session('a')] }))
    send(ana, report('r2', { machine: mini(), sessions: [session('b'), session('c'), session('d')] }))
    send(ana, report('r3', { machine: machine('mini', { memoryBytes: 100e9 }), sessions: [session('e')] }))
    // One session takes 10 GB, and 35 are left below the warning.
    expect(wall(ana).machines[0]!.verdict).toEqual({ level: 'good', text: 'Room for 3 more' })
    // A reporter that is gone counts for neither.
    send(ana, report('r4', { machine: mini(90e9), sessions: [session('f')] }), t0 - HOUR)
    expect(wall(ana).machines[0]!.verdict).toEqual({ level: 'good', text: 'Room for 3 more' })
  })

  test('one silent container leaves the machine live, and only its sessions without signal', () => {
    const { ana, send, wall } = setUp()
    send(ana, report('r1', { sessions: [session('a')] }), t0 + 5 * MINUTE)
    send(ana, report('r2', { machine: machine('workstation', { container: { name: 'c' } }), sessions: [session('b')] }), t0)
    const w = wall(ana, t0 + 5 * MINUTE)
    expect(w.machines).toMatchObject([{ signal: 'live' }])
    expect(w.sessions.map(s => [s.id, s.state])).toEqual([['a', 'working'], ['b', 'no-signal']])
    expect(wall(ana, t0 + HOUR).machines).toMatchObject([{ signal: 'silent' }])
  })

  test('after all said goodbye it has no sessions, keeps its load, and goes after the grey days', () => {
    const { db, ana, send, wall } = setUp()
    send(ana, report('r1', { machine: machine('mini', { load: load('host', 10, 5e9) }), sessions: [session('a')] }))
    send(ana, report('r1', { machine: undefined }, true), t0 + 1000)
    const later = t0 + HOUR
    expect(wall(ana, later)).toMatchObject({
      sessions: [], machines: [{
        signal: 'no-sessions', load: { cpu: 10 }, loadAt: iso(t0), lastSeen: iso(t0 + 1000),
        verdict: { level: 'unknown', text: 'No sessions' },
      }],
    })
    expect(cleanUp(db, t0 + 1000 + 3 * DAY)).toBe(false)
    expect(cleanUp(db, t0 + 1001 + 3 * DAY)).toBe(true)
    expect(wall(ana, t0 + 1001 + 3 * DAY).machines).toEqual([])
  })

  test('a goodbye that brings a load says when that was', () => {
    const { ana, send, wall } = setUp()
    send(ana, report('r1', { machine: machine('mini', { load: load('host', 10) }) }), t0)
    send(ana, report('r1', { machine: machine('mini', { load: load('host', 12) }) }, true), t0 + 1000)
    expect(wall(ana, t0 + HOUR).machines[0]).toMatchObject({ load: { cpu: 12 }, loadAt: iso(t0 + 1000) })
  })

  test('a silent machine promises nothing, and keeps its last load', () => {
    const { ana, send, wall } = setUp()
    send(ana, report('r1', { machine: machine('mini', { load: load('host', 10) }), sessions: [session('a')] }))
    expect(wall(ana, t0 + HOUR).machines[0]).toMatchObject({
      signal: 'silent', load: { cpu: 10 }, loadAt: iso(t0), verdict: { level: 'unknown', text: 'No signal' },
    })
  })

  test('load and memory of the verdict are those of one reporter', () => {
    const { ana, send, wall } = setUp()
    const host = machine('macbook', { memoryBytes: 64e9, load: load('host', 10) })
    send(ana, report('r1', { machine: host }))
    send(ana, report('r1', { machine: host }, true))
    send(ana, report('r2', {
      machine: machine('macbook', { memoryBytes: 8e9, load: { ...load('vm', 10, 2e9), memory: 60 } }),
      sessions: [session('a'), session('b')],
    }))
    expect(wall(ana).machines).toMatchObject([
      { memoryBytes: 64e9, load: { seenFrom: 'vm' }, verdict: { level: 'good', text: 'Room for 1 more' } },
    ])
  })

  test('a load that no live reporter brought gives no verdict', () => {
    const { ana, send, wall } = setUp()
    send(ana, report('r1', { machine: machine('mini', { load: load('host', 99) }) }), t0)
    send(ana, report('r1', { machine: undefined }, true), t0 + 1000)
    send(ana, report('r2', { machine: machine('mini'), sessions: [session('a')] }), t0 + 2000)
    expect(wall(ana, t0 + 2000).machines).toMatchObject([{
      signal: 'live', load: { cpu: 99 }, loadAt: iso(t0), verdict: { level: 'unknown', text: 'Load not known' },
    }])
  })

  test('a machine without load says so', () => {
    const { ana, send, wall } = setUp()
    send(ana, report('r1'))
    expect(wall(ana).machines[0]).not.toHaveProperty('load')
    expect(wall(ana).machines[0]).not.toHaveProperty('loadAt')
    expect(wall(ana).machines[0]!.verdict).toEqual({ level: 'unknown', text: 'Load not known' })
  })
})

test('200 sessions of 20 people and 20 projects are read in under 50 ms', () => {
  const { db, send, wall } = setUp()
  const people = Array.from({ length: 20 }, (_, i) => addPerson(db, `Person${i}`))
  const projects = Array.from({ length: 20 }, () => ({ id: randomUUID(), name: 'Orchard', key: KEY }))
  for (const [i, person] of people.entries()) {
    send(person, report(`r${i}`, {
      machine: machine('mini', { load: load('host', 10, 5e9) }), projects,
      sessions: Array.from({ length: 10 }, (_, n) => session(`s${i}-${n}`, {
        project: projects[n + (i % 2) * 10]!.id, details: { folder: '/home/dev/orchard', tokensIn: 5 },
      })),
    }))
  }
  db.prepare('UPDATE person SET admin = 1 WHERE id = ?').run(people[1]!)
  for (const viewer of [people[0]!, people[1]!]) {
    expect(wall(viewer).sessions).toHaveLength(200)
    const times = Array.from({ length: 5 }, () => {
      const start = performance.now()
      wall(viewer)
      return performance.now() - start
    })
    expect(Math.min(...times)).toBeLessThan(50)
  }
})

describe('the repository of a session', () => {
  const send = (db: Db, person: string, seq: number, more: Partial<ReportedSession>, ended: Report['ended'] = []) => {
    const r = report('10000000-0000-4000-8000-000000000001',
      { sessions: ended.length ? [] : [session('s', more)], ended })
    applyReport(db, person, { ...r, reporter: { ...r.reporter, seq } }, t0)
    return readWall(db, person, t0, t0).sessions[0]!
  }

  test('is on the wall as the last report named it, and a report without it takes it away', () => {
    const db = memoryDb()
    const ana = addPerson(db)
    expect(send(db, ana, 1, { repo: 'bookstore-api' }).repo).toBe('bookstore-api')
    expect(send(db, ana, 2, { repo: 'bookstore-web' }).repo).toBe('bookstore-web')
    expect(send(db, ana, 3, {})).not.toHaveProperty('repo')
  })

  test('stays with a session that crashed', () => {
    const db = memoryDb()
    const ana = addPerson(db)
    send(db, ana, 1, { repo: 'bookstore-api' })
    expect(send(db, ana, 2, {}, crash('s', t0))).toMatchObject({ state: 'stopped', repo: 'bookstore-api' })
  })

  test.each(['\u200B', ' \u2060\uFEFF ', '\u202E\u2066', '\u3164', '\u00AD'])(
    'of invisible characters alone, %j, is none, as is such a command', (name) => {
      const db = memoryDb()
      const ana = addPerson(db)
      expect(() => send(db, ana, 1, { repo: name })).toThrow('sessions[0].repo is empty')
      expect(() => send(db, ana, 1, { details: { repo: name } })).toThrow('sessions[0].details.repo is empty')
      expect(() => send(db, ana, 1, { command: { name, works: true, startedAt: iso(t0) } }))
        .toThrow('sessions[0].command.name is empty')
    })

  test('no text keeps a mark that turns the direction of what follows it', () => {
    const db = memoryDb()
    const ana = addPerson(db)
    const marks = '\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069'
    expect(send(db, ana, 1, { repo: `book${marks}store`, summary: `reading${marks} lists`, details: { repo: `no${marks}tes` } }))
      .toMatchObject({ repo: 'bookstore', summary: 'reading lists', details: { repo: 'notes' } })
  })

  test('is cleaned like a text, and refused where nothing is left of it', () => {
    const db = memoryDb()
    const ana = addPerson(db)
    expect(send(db, ana, 1, { repo: 'book\u0007store\napi' }).repo).toBe('bookstore api')
    expect(() => send(db, ana, 2, { repo: ' \t ' })).toThrow('sessions[0].repo is empty')
  })
})

describe('the answer of the wall', () => {
  test('it is compressed for who takes that, and the same', async () => {
    const { app } = await startApp()
    const { id, cookie } = signedIn(app, 'Ana')
    applyReport(app.db, id, report(randomUUID(), { sessions: Array.from({ length: 50 }, (_, i) => session(`s${i}`)) }), app.now())
    const get = (encoding?: string) => app.inject({ url: '/api/v1/wall', headers: { cookie, ...(encoding !== undefined && { 'accept-encoding': encoding }) } })
    const plain = await get()
    expect(plain.headers['content-encoding']).toBeUndefined()
    const { sessions } = plain.json() as Wall
    expect(sessions).toHaveLength(50)
    for (const encoding of ['gzip', 'br, GZIP;q=0.5', 'deflate, gzip, br, zstd', '*']) {
      const res = await get(encoding)
      expect([res.statusCode, res.headers['content-encoding'], res.headers.vary, res.headers['content-type']], encoding)
        .toEqual([200, 'gzip', 'accept-encoding', plain.headers['content-type']])
      expect(Number(res.headers['content-length'])).toBe(res.rawPayload.length)
      expect(res.rawPayload.length).toBeLessThan(plain.rawPayload.length / 4)
      expect((JSON.parse(gunzipSync(res.rawPayload).toString()) as Wall).sessions).toEqual(sessions)
    }
    for (const encoding of ['', 'br', 'identity', 'gzip;q=0', 'gzip; q=0.0, br', '*;q=0', 'xgzip']) {
      const res = await get(encoding)
      expect([res.headers['content-encoding'], res.headers.vary], encoding).toEqual([undefined, 'accept-encoding'])
      expect((res.json() as Wall).sessions).toEqual(sessions)
    }
  })
})
