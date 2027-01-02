import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Report } from '../../contract/report.ts'
import { everyMinute } from '../../server/events.ts'
import { createKey } from '../../server/keys.ts'
import { createInvitation, removePerson, setTeam } from '../../server/people.ts'
import { resolveProject, setStatus } from '../../server/projects.ts'
import { hashToken } from '../../server/secrets.ts'
import { createSignIn } from '../../server/signin.ts'
import { post, signedIn, startApp } from '../helpers.ts'

const t0 = Date.parse('2026-12-31T10:00:00Z')
const P = '3f2b8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b10'
const ref = { id: P, name: 'Orchard', key: 'wbp_example-orchard' }
const REPORTER = '4c1a8f3e-92d7-4b05-bc6e-27a0f5d1983b'
const SECOND = '5d2b9f4a-92d7-4b05-bc6e-27a0f5d1983b' // another machine of Ana's, with a session of her own alone
const CHANGE = 'event: change\ndata: \n\n'

afterEach(() => { vi.useRealTimers() })

// Ana and Marko are in Orchard, where Ana has a session. Walt waits, Rita was removed, and Eve has
// nothing to do with it.
async function setUp() {
  let now = t0
  const { app, db } = await startApp({ now: () => now })
  const ana = signedIn(app, 'Ana')
  const marko = signedIn(app, 'Marko')
  const walt = signedIn(app, 'Walt')
  const rita = signedIn(app, 'Rita')
  const eve = signedIn(app, 'Eve')
  const admin = signedIn(app, { name: 'Admin', admin: true })
  const { key } = createKey(db, ana.id, 'mini', now)
  let seq = 0
  const report = (more: Partial<Report> = {}) => post(app, '/api/v1/report', {
    v: 1, reporter: { id: REPORTER, seq: ++seq, version: '1', scope: 'everything' }, projects: [ref],
    sessions: [{
      id: 'a', kind: 'interactive', state: 'working', since: '2026-12-31T09:00:00Z', startedAt: '2026-12-31T09:00:00Z',
      summary: 's', project: P,
    }],
    ended: [], ...more,
  }, { authorization: `Bearer ${key}` })
  expect((await report()).statusCode).toBe(200)
  resolveProject(db, marko.id, ref, now)
  resolveProject(db, walt.id, { ...ref, key: 'wbp_another' }, now)
  resolveProject(db, rita.id, ref, now)
  setStatus(db, P, rita.id, 'removed', { by: admin.id })

  type Who = { id: string; cookie: string }
  const open = (who: Who) => {
    const stream = new PassThrough({ encoding: 'utf8' })
    app.events.open(who.id, hashToken(who.cookie.slice('watchbill='.length)), stream)
    let text = ''
    stream.on('data', chunk => { text += chunk })
    stream.resume()
    return { stream, read: () => text.replace(/^:\n\n/, '') }
  }
  const loose = (more: Partial<Report> = {}) => report({
    reporter: { id: SECOND, seq: ++seq, version: '1', scope: 'everything' }, projects: [],
    sessions: [{
      id: 'own', kind: 'interactive', state: 'working', since: '2026-12-31T09:00:00Z',
      startedAt: '2026-12-31T09:00:00Z', summary: 's',
    }],
    ...more,
  })
  // What each of them is told, on connections that are new.
  async function told(change: () => unknown): Promise<string[]> {
    const all = Object.entries({ ana, marko, walt, rita, eve, admin }).map(([name, who]) => ({ name, ...open(who) }))
    await change()
    await new Promise(setImmediate)
    const names = all.filter(c => c.read().includes(CHANGE)).map(c => c.name)
    for (const c of all) c.stream.destroy()
    await new Promise(setImmediate)
    return names
  }
  const as = (who: Who, method: 'PUT' | 'PATCH' | 'DELETE' | 'POST', url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { cookie: who.cookie } })
  return { app, db, ana, marko, walt, rita, eve, admin, report, loose, open, told, as, later: (ms: number) => { now += ms }, now: () => now }
}

describe('who is told of a change', () => {
  const ALL_IN = ['ana', 'marko', 'admin']

  test('of a report: the owner, the members of its projects, and the admins', async () => {
    const { report, told } = await setUp()
    expect(await told(() => report())).toEqual(ALL_IN)
  })

  test('of a report that takes the last session of a project away: its members too', async () => {
    const { report, told } = await setUp()
    expect(await told(() => report({ projects: [], sessions: [] }))).toEqual(ALL_IN)
  })

  test('of a report of another machine with a session of its own: the owner alone', async () => {
    const { loose, told } = await setUp()
    expect(await told(() => loose())).toEqual(['ana'])
    expect(await told(() => loose())).toEqual(['ana'])
    expect(await told(() => loose({ sessions: [] }))).toEqual(['ana'])
  })

  test('a machine of hers that has not fetched the identity: those who see the project, once she has said what it is', async () => {
    const { report, loose, told } = await setUp()
    const ADDRESS = 'addr:0123abc'
    const unnamed = () => loose({
      projects: [{ id: ADDRESS, name: 'orchard-specs' }],
      sessions: [{ id: 'own', kind: 'interactive', state: 'working', since: '2026-12-31T09:00:00Z',
        startedAt: '2026-12-31T09:00:00Z', summary: 's', project: ADDRESS }],
    })
    expect(await told(unnamed)).toEqual(['ana'])
    expect(await told(() => loose({ sessions: [] }))).toEqual(['ana'])
    await report({ projects: [{ ...ref, was: ADDRESS }] })
    expect(await told(unnamed)).toEqual(ALL_IN) // it is a new session in Orchard
    expect(await told(() => loose({ sessions: [] }))).toEqual(ALL_IN)
  })

  test('of a report of somebody who waits: nobody else', async () => {
    const { app, db, walt, told } = await setUp()
    const { key } = createKey(db, walt.id, 'mini', app.now())
    expect(await told(() => post(app, '/api/v1/report', {
      v: 1, reporter: { id: REPORTER, seq: 1, version: '1', scope: 'everything' }, ended: [],
      projects: [{ ...ref, key: 'wbp_another' }],
      sessions: [{
        id: 'w', kind: 'interactive', state: 'working', since: '2026-12-31T09:00:00Z',
        startedAt: '2026-12-31T09:00:00Z', summary: 's', project: P,
      }],
    }, { authorization: `Bearer ${key}` }))).toEqual(['walt'])
  })

  test('of a report that makes somebody start to wait: that person and the admins', async () => {
    const { app, db, eve, told } = await setUp()
    const { key } = createKey(db, eve.id, 'mini', app.now())
    let seq = 0
    const send = () => post(app, '/api/v1/report', {
      v: 1, reporter: { id: REPORTER, seq: ++seq, version: '1', scope: 'everything' }, ended: [], sessions: [],
      projects: [{ ...ref, key: 'wbp_another' }],
    }, { authorization: `Bearer ${key}` })
    expect(await told(send)).toEqual(['eve', 'admin'])
    expect(await told(send)).toEqual(['eve']) // waits still: nothing new for the admins
  })

  test('of a report that makes the members wait: they are told', async () => {
    const { report, told } = await setUp()
    expect(await told(() => report({ projects: [{ ...ref, approval: 'admin' }] }))).toEqual(ALL_IN)
  })

  test('of a check, as of a report: who asks, the members and the admins', async () => {
    const { app, db, ana, walt, eve, told } = await setUp()
    const ask = (who: { id: string }, key: string) => {
      const api = createKey(db, who.id, 'mini', app.now()).key
      return () => post(app, '/api/v1/epic-check',
        { v: 1, scope: 'everything', project: { ...ref, key }, key: 'ORCH-010', sessionId: 'asking' },
        { authorization: `Bearer ${api}` })
    }
    expect(await told(ask(ana, ref.key))).toEqual(ALL_IN)
    expect(await told(ask(walt, 'wbp_another'))).toEqual(['walt'])
    expect(await told(ask(eve, 'wbp_another'))).toEqual(['eve', 'admin']) // starts to wait
    expect(await told(ask(eve, ref.key))).toEqual(['ana', 'marko', 'eve', 'admin']) // is in now
  })

  test('nobody, of a report that is stale', async () => {
    const { report, told } = await setUp()
    const stale = { reporter: { id: REPORTER, seq: 0, version: '1', scope: 'everything' } } as Partial<Report>
    expect(await told(async () => expect((await report(stale)).json()).toMatchObject({ stale: true }))).toEqual([])
  })

  test('of a click on one person: that person, the members and the admins', async () => {
    const { as, told, admin, marko, walt, rita } = await setUp()
    const put = (who: { id: string }, status: string) =>
      () => as(admin, 'PUT', `/api/v1/projects/${P}/people/${who.id}`, { status, keepKey: status === 'member' || undefined })
    expect(await told(put(marko, 'removed'))).toEqual(ALL_IN)
    expect(await told(put(walt, 'member'))).toEqual(['ana', 'walt', 'admin'])
    expect(await told(put(rita, 'member'))).toEqual(['ana', 'walt', 'rita', 'admin'])
  })

  test('of a change of a project: those who are in before or after it', async () => {
    const { as, told, admin, walt } = await setUp()
    const patch = (body: object) => () => as(admin, 'PATCH', `/api/v1/projects/${P}`, body)
    expect(await told(patch({ approval: 'admin' }))).toEqual(ALL_IN) // Ana and Marko wait now
    expect(await told(patch({ approval: null }))).toEqual(ALL_IN)
    expect(await told(patch({ acceptKeyOf: walt.id }))).toEqual(['ana', 'marko', 'walt', 'admin'])
  })

  test('of forgetting a project: whoever had it on their wall', async () => {
    const { as, told, admin } = await setUp()
    expect(await told(() => as(admin, 'DELETE', `/api/v1/projects/${P}`)))
      .toEqual(['ana', 'marko', 'walt', 'rita', 'admin'])
  })

  test('of a dismissal: who saw the session', async () => {
    const { as, told, loose, ana, later } = await setUp()
    await loose()
    later(121_000)
    expect(await told(() => as(ana, 'POST', '/api/v1/sessions/own/dismiss'))).toEqual(['ana'])
    expect(await told(() => as(ana, 'POST', '/api/v1/sessions/a/dismiss'))).toEqual(ALL_IN)
  })

  test('of a new name: the person, who sees them, and the admins', async () => {
    const { as, told, ana, walt, eve } = await setUp()
    expect(await told(() => as(ana, 'PUT', '/api/v1/me', { name: 'Ana B' }))).toEqual(ALL_IN)
    expect(await told(() => as(walt, 'PUT', '/api/v1/me', { name: 'Walt B' }))).toEqual(['walt', 'admin'])
    expect(await told(() => as(eve, 'PUT', '/api/v1/me', { name: 'Eve B' }))).toEqual(['eve', 'admin'])
    expect(await told(() => as(eve, 'PUT', '/api/v1/me', { view: 'team' }))).toEqual([])
    expect(await told(() => as(eve, 'PUT', '/api/v1/me', { compactBelow: 1_000_000 }))).toEqual([])
  })

  test('of a role of a person', async () => {
    const { as, told, admin, marko, walt, eve } = await setUp()
    const role = (who: { id: string }, is: boolean) => () => as(admin, 'PATCH', `/api/v1/people/${who.id}`, { admin: is })
    expect(await told(role(eve, true))).toEqual(['eve', 'admin'])
    expect(await told(role(marko, true))).toEqual(['ana', 'marko', 'eve', 'admin'])
    expect(await told(role(walt, true))).toEqual(['ana', 'marko', 'walt', 'eve', 'admin']) // in by the role now
  })

  test('of a removal of a person', async () => {
    const { as, told, admin, walt, rita, eve, ana } = await setUp()
    const remove = (who: { id: string }) => () => as(admin, 'DELETE', `/api/v1/people/${who.id}`)
    for (const who of [walt, rita, eve]) expect(await told(remove(who))).toEqual(['admin'])
    expect(await told(remove(ana))).toEqual(['marko', 'admin'])
  })

  test('of an accepted invitation: the admins', async () => {
    const { app, db, told, admin } = await setUp()
    setTeam(db, true)
    const token = createInvitation(db, { email: 'new@example.com', name: 'New' }, admin.id, app.now())
    expect(await told(() => post(app, `/api/v1/invitations/${token}`, { password: 'a long password' })))
      .toEqual(['admin'])
  })

  test('of what a minute brings: a session that turns grey, once, and one that goes', async () => {
    const { app, told, later, now } = await setUp()
    later(120_000)
    expect(await told(() => everyMinute(app, t0 - 60_000, now()))).toEqual([])
    later(1000)
    expect(await told(() => everyMinute(app, t0 + 120_000, now()))).toEqual(ALL_IN)
    const last = now()
    later(60_000)
    expect(await told(() => everyMinute(app, last, now()))).toEqual([])
    later(3 * 24 * 60 * 60 * 1000)
    expect(await told(() => everyMinute(app, now() - 60_000, now()))).toEqual(ALL_IN)
    expect(app.db.prepare('SELECT count(*) AS n FROM session').get()!.n).toBe(0)
  })

  test('of a silent session of its own alone: the owner', async () => {
    const { app, db, loose, told, later, now } = await setUp()
    await loose()
    db.prepare('DELETE FROM reporter WHERE id = ?').run(REPORTER)
    later(121_000)
    expect(await told(() => everyMinute(app, t0, now()))).toEqual(['ana'])
  })
})

describe('a connection', () => {
  test('is told once at once, and then at most once a second', async () => {
    const { app, ana, open } = await setUp()
    vi.useFakeTimers()
    const { read } = open(ana)
    const times = () => read().split(CHANGE).length - 1
    const tell = () => app.events.tell(new Set([ana.id]))
    tell(); tell(); tell()
    await vi.advanceTimersByTimeAsync(999)
    expect(times()).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(times()).toBe(2)
    await vi.advanceTimersByTimeAsync(5000)
    expect(times()).toBe(2)
  })

  test('gets an event "beat" every 25 seconds, which the page can hear', async () => {
    const { ana, open } = await setUp()
    vi.useFakeTimers()
    const { read } = open(ana)
    await vi.advanceTimersByTimeAsync(50_000)
    expect(read()).toBe('event: beat\ndata: \n\n'.repeat(2))
  })

  test('is one of at most 10 of a person: the oldest is closed', async () => {
    const { ana, marko, open } = await setUp()
    const other = open(marko)
    const all = Array.from({ length: 11 }, () => open(ana))
    expect(all.map(c => c.stream.writableEnded)).toEqual([true, ...Array(10).fill(false)])
    expect(other.stream.writableEnded).toBe(false)
  })

  test('that is closed for a newer one is told so first', async () => {
    const { ana, open } = await setUp()
    const all = Array.from({ length: 11 }, () => open(ana))
    await new Promise(setImmediate)
    expect(all.map(c => c.read())).toEqual(['event: full\ndata: \n\n', ...Array(10).fill('')])
  })

  test('where the oldest of 11 has a sign-in that ended, only that one is closed', async () => {
    const { app, db, ana, open } = await setUp()
    const old = open(ana)
    const cookie = `watchbill=${createSignIn(db, ana.id, app.now())}`
    await post(app, '/api/v1/signout', undefined, { cookie: ana.cookie })
    const all = [old, ...Array.from({ length: 10 }, () => open({ id: ana.id, cookie }))]
    await new Promise(setImmediate)
    expect(all.map(c => c.stream.writableEnded)).toEqual([true, ...Array(10).fill(false)])
  })

  test.each([
    ['whose sign-in ends', (s: Awaited<ReturnType<typeof setUp>>) => post(s.app, '/api/v1/signout', undefined, { cookie: s.marko.cookie })],
    ['whose sign-in runs out', (s: Awaited<ReturnType<typeof setUp>>) => { s.later(31 * 24 * 60 * 60 * 1000) }],
    ['of a removed person', (s: Awaited<ReturnType<typeof setUp>>) => { removePerson(s.db, s.marko.id) }],
  ] as const)('%s is closed within the minute, and told nothing more', async (_, end) => {
    const s = await setUp()
    vi.useFakeTimers()
    const beat = s.open(s.marko)
    const quiet = s.open(s.marko)
    await end(s)
    s.app.events.tell(new Set([s.marko.id]))
    expect(beat.read()).toBe('')
    await vi.advanceTimersByTimeAsync(60_000)
    expect([beat.stream.writableEnded, quiet.stream.writableEnded]).toEqual([true, true])
  })
})

describe('GET /api/v1/events', () => {
  async function listening() {
    const s = await setUp()
    const url = `${await s.app.listen({ port: 0, host: '127.0.0.1' })}/api/v1/events`
    return { ...s, url }
  }

  test('needs a sign-in', async () => {
    const { app } = await setUp()
    expect((await app.inject('/api/v1/events')).statusCode).toBe(401)
  })

  test('is a stream of events, which ends when the server stops, in under a second', async () => {
    const times: number[] = []
    for (let i = 0; i < 5; i++) { // the best of five, since something else can run beside them
      const { app, url, ana, report } = await listening()
      const res = await fetch(url, { headers: { cookie: ana.cookie } })
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/event-stream')
      expect(res.headers.get('cache-control')).toBe('no-store')
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
      expect((await reader.read()).value).toBe(':\n\n')
      await report()
      expect((await reader.read()).value).toBe(CHANGE)
      const start = performance.now()
      await app.close()
      times.push(performance.now() - start)
      expect((await reader.read()).done).toBe(true)
    }
    expect(Math.min(...times)).toBeLessThan(1000)
  }, 30_000)

  test('forgets a caller who goes away', async () => {
    const { app, url, ana } = await listening()
    const gone = new AbortController()
    const res = await fetch(url, { headers: { cookie: ana.cookie }, signal: gone.signal })
    await res.body!.getReader().read()
    expect(app.events.count()).toBe(1)
    gone.abort()
    await expect.poll(() => app.events.count()).toBe(0)
    await app.close()
  })
})
