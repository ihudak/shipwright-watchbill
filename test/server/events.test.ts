import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Report } from '../../contract/report.ts'
import { everyMinute } from '../../server/events.ts'
import { createKey } from '../../server/keys.ts'
import { removePerson } from '../../server/people.ts'
import { resolveProject } from '../../server/projects.ts'
import { hashToken } from '../../server/secrets.ts'
import { post, signedIn, startApp } from '../helpers.ts'

const t0 = Date.parse('2026-12-31T10:00:00Z')
const P = '3f2b8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b10'
const ref = { id: P, name: 'Orchard', key: 'wbp_example-orchard' }
const REPORTER = '4c1a8f3e-92d7-4b05-bc6e-27a0f5d1983b'
const CHANGE = 'event: change\ndata: \n\n'

afterEach(() => { vi.useRealTimers() })

// Ana and Marko are in Orchard, where Ana has a session. Eve has nothing to do with it.
async function setUp() {
  let now = t0
  const { app, db } = await startApp({ now: () => now })
  const ana = signedIn(app, 'Ana')
  const marko = signedIn(app, 'Marko')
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

  type Who = { id: string; cookie: string }
  const open = (who: Who) => {
    const stream = new PassThrough({ encoding: 'utf8' })
    app.events.open(who.id, hashToken(who.cookie.slice('watchbill='.length)), stream)
    let text = ''
    stream.on('data', chunk => { text += chunk })
    stream.resume()
    return { stream, read: () => text.replace(/^:\n\n/, '') }
  }
  // What each of the four is told, on connections that are new.
  async function told(change: () => unknown): Promise<string[]> {
    const all = Object.entries({ ana, marko, eve, admin }).map(([name, who]) => ({ name, ...open(who) }))
    await change()
    await new Promise(setImmediate)
    const names = all.filter(c => c.read().includes(CHANGE)).map(c => c.name)
    for (const c of all) c.stream.destroy()
    await new Promise(setImmediate)
    return names
  }
  const as = (who: Who, method: 'PUT' | 'PATCH' | 'DELETE' | 'POST', url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { cookie: who.cookie } })
  return { app, db, ana, marko, eve, admin, report, open, told, as, later: (ms: number) => { now += ms }, now: () => now }
}

describe('who is told of a change', () => {
  test('of a report: the owner, the members of its projects, and the admins', async () => {
    const { report, told } = await setUp()
    expect(await told(() => report())).toEqual(['ana', 'marko', 'admin'])
  })

  test('of a report that takes the last session of a project away: its members too', async () => {
    const { report, told } = await setUp()
    expect(await told(() => report({ projects: [], sessions: [] }))).toEqual(['ana', 'marko', 'admin'])
  })

  test('nobody, of a report that is stale or refused', async () => {
    const { report, told } = await setUp()
    const stale = { v: 1, reporter: { id: REPORTER, seq: 0, version: '1', scope: 'everything' } } as Partial<Report>
    expect(await told(() => report(stale))).toEqual([])
  })

  test('of a removal from a project: who was removed too', async () => {
    const { as, told, admin, marko } = await setUp()
    expect(await told(() => as(admin, 'PUT', `/api/v1/projects/${P}/people/${marko.id}`, { status: 'removed' })))
      .toEqual(['ana', 'marko', 'admin'])
  })

  test('of a change of a project, and of forgetting it', async () => {
    const { as, told, admin } = await setUp()
    expect(await told(() => as(admin, 'PATCH', `/api/v1/projects/${P}`, { approval: 'admin' })))
      .toEqual(['ana', 'marko', 'admin'])
    expect(await told(() => as(admin, 'DELETE', `/api/v1/projects/${P}`))).toEqual(['ana', 'marko', 'admin'])
  })

  test('of a dismissal', async () => {
    const { as, told, ana, later } = await setUp()
    later(121_000)
    expect(await told(() => as(ana, 'POST', '/api/v1/sessions/a/dismiss'))).toEqual(['ana', 'marko', 'admin'])
  })

  test('of a new name: the person and who sees them', async () => {
    const { as, told, ana, eve } = await setUp()
    expect(await told(() => as(ana, 'PUT', '/api/v1/me', { name: 'Ana B' }))).toEqual(['ana', 'marko', 'admin'])
    expect(await told(() => as(eve, 'PUT', '/api/v1/me', { view: 'team' }))).toEqual([])
  })

  test('of a role and of a removal of a person', async () => {
    const { as, told, admin, marko, ana } = await setUp()
    expect(await told(() => as(admin, 'PATCH', `/api/v1/people/${marko.id}`, { admin: true })))
      .toEqual(['ana', 'marko', 'admin'])
    expect(await told(() => as(admin, 'DELETE', `/api/v1/people/${ana.id}`))).toEqual(['marko', 'admin'])
  })

  test('of what a minute brings: a session that turns grey, once, and one that goes', async () => {
    const { app, told, later, now } = await setUp()
    later(120_000)
    expect(await told(() => everyMinute(app, t0 - 60_000, now()))).toEqual([])
    later(1000)
    expect(await told(() => everyMinute(app, t0 + 120_000, now()))).toEqual(['ana', 'marko', 'admin'])
    const last = now()
    later(60_000)
    expect(await told(() => everyMinute(app, last, now()))).toEqual([])
    later(3 * 24 * 60 * 60 * 1000)
    expect(await told(() => everyMinute(app, now() - 60_000, now()))).toEqual(['ana', 'marko', 'admin'])
    expect(app.db.prepare('SELECT count(*) AS n FROM session').get()!.n).toBe(0)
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

  test('gets a comment every 25 seconds', async () => {
    const { ana, open } = await setUp()
    vi.useFakeTimers()
    const { read } = open(ana)
    await vi.advanceTimersByTimeAsync(50_000)
    expect(read()).toBe(':\n\n:\n\n')
  })

  test('is one of at most 10 of a person: the oldest is closed', async () => {
    const { ana, marko, open } = await setUp()
    const other = open(marko)
    const all = Array.from({ length: 11 }, () => open(ana))
    expect(all.map(c => c.stream.writableEnded)).toEqual([true, ...Array(10).fill(false)])
    expect(other.stream.writableEnded).toBe(false)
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
    expect(performance.now() - start).toBeLessThan(1000)
    expect((await reader.read()).done).toBe(true)
  })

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
