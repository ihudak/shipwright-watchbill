import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, test } from 'vitest'
import { openDb } from '../../server/db.ts'
import { createKey, personOfKey } from '../../server/keys.ts'
import { addPerson, memoryDb, post, signedIn, startApp } from '../helpers.ts'

type App = Awaited<ReturnType<typeof startApp>>['app']

const REPORT = {
  v: 1,
  reporter: { id: '4c1a8f3e-92d7-4b05-bc6e-27a0f5d1983b', seq: 1, version: '0.1.0', scope: 'work' },
  projects: [], sessions: [], ended: [],
}
const NO_KEY = [401, { error: 'The API key is missing or not valid' }]

const answer = (res: { statusCode: number; json: () => unknown }) => [res.statusCode, res.json()]
const bearer = (key: string) => ({ authorization: `Bearer ${key}` })
const report = (app: App, headers: Record<string, string> = {}) => post(app, '/api/v1/report', REPORT, headers)

async function setUp() {
  const clock = { now: 1_000_000 }
  const { app, db } = await startApp({ now: () => clock.now })
  const ana = signedIn(app, 'Ana')
  const make = async (cookie = ana.cookie, name = 'workstation') =>
    (await post(app, '/api/v1/keys', { name }, { cookie })).json() as { id: string; key: string }
  const list = async (cookie = ana.cookie) => (await app.inject({ url: '/api/v1/keys', headers: { cookie } })).json()
  const revoke = (id: string, cookie = ana.cookie) =>
    app.inject({ method: 'DELETE', url: `/api/v1/keys/${id}`, headers: { cookie } })
  return { app, db, clock, ana, make, list, revoke }
}

describe('keys', () => {
  const dirs: string[] = []
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true }) })

  test('the key is shown once and stands nowhere in the database file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'watchbill-'))
    dirs.push(dir)
    const db = openDb(join(dir, 'watchbill.db'))
    const ana = addPerson(db)
    const { id, key } = createKey(db, ana, 'workstation', 5)
    expect(key).toMatch(/^wbk_[\w-]{43}$/)
    expect(personOfKey(db, `Bearer ${key}`, 10)).toBe(ana)
    for (const file of readdirSync(dir)) expect(readFileSync(join(dir, file)).includes(key)).toBe(false)
    db.close()
    for (const file of readdirSync(dir)) expect(readFileSync(join(dir, file)).includes(key)).toBe(false)
    expect(id).not.toContain(key)
  })

  test('are listed with their dates, and no key', async () => {
    const { app, clock, make, list, revoke } = await setUp()
    const { id, key } = await make(undefined, ' work\u0007station ')
    const created = new Date(clock.now).toISOString()
    expect(await list()).toEqual([{ id, name: 'workstation', created, lastUsed: null, revoked: null }])
    clock.now += 1000
    expect((await report(app, bearer(key))).statusCode).toBe(200)
    const used = new Date(clock.now).toISOString()
    expect((await list())[0].lastUsed).toBe(used)
    clock.now += 59_999
    await report(app, bearer(key))
    expect((await list())[0].lastUsed).toBe(used) // written at most once a minute
    clock.now += 1
    await report(app, bearer(key))
    expect((await list())[0].lastUsed).toBe(new Date(clock.now).toISOString())

    expect((await revoke(id)).statusCode).toBe(200)
    const revoked = new Date(clock.now).toISOString()
    clock.now += 5000
    expect((await revoke(id)).statusCode).toBe(200)
    expect(await list()).toMatchObject([{ id, revoked }]) // it stays, with the date it was revoked first
  })

  test('need a name', async () => {
    const { app, ana } = await setUp()
    for (const body of [{}, { name: '  ' }, { name: null }])
      expect(answer(await post(app, '/api/v1/keys', body, { cookie: ana.cookie })))
        .toEqual([400, { error: 'The name is missing', field: 'name' }])
  })

  test('at most 50 that are not revoked', async () => {
    const { app, ana, make, revoke } = await setUp()
    const first = await make()
    for (let i = 1; i < 50; i++) await make()
    expect(answer(await post(app, '/api/v1/keys', { name: 'mini' }, { cookie: ana.cookie })))
      .toEqual([409, { error: 'You have 50 keys. Revoke one first' }])
    expect((await make(signedIn(app, 'Marko').cookie)).key).toBeDefined()
    await revoke(first.id)
    expect((await make()).key).toBeDefined()
  })

  test('need a sign-in', async () => {
    const { app, make } = await setUp()
    const { key } = await make()
    for (const headers of [{}, bearer(key)]) {
      expect((await app.inject({ url: '/api/v1/keys', headers })).statusCode).toBe(401)
      expect((await post(app, '/api/v1/keys', { name: 'mini' }, headers)).statusCode).toBe(401)
      expect((await app.inject({ method: 'DELETE', url: '/api/v1/keys/x', headers })).statusCode).toBe(401)
    }
  })

  test('one person cannot see or revoke the key of another', async () => {
    const { app, make, list, revoke } = await setUp()
    const { id, key } = await make()
    const marko = signedIn(app, 'Marko')
    expect(await list(marko.cookie)).toEqual([])
    expect(answer(await revoke(id, marko.cookie))).toEqual([404, { error: 'This key is not there' }])
    expect((await report(app, bearer(key))).statusCode).toBe(200)
  })
})

describe('a call with a key', () => {
  test('that is revoked, unknown or missing gives 401', async () => {
    const { app, make, revoke } = await setUp()
    const { id, key } = await make()
    expect((await report(app, bearer(key))).statusCode).toBe(200)
    await revoke(id)
    for (const headers of [bearer(key), bearer('wbk_unknown'), {}, { authorization: key }])
      expect(answer(await report(app, headers))).toEqual(NO_KEY)
  })

  test('is refused before its body is read', async () => {
    const { app } = await setUp()
    const res = await app.inject({
      method: 'POST', url: '/api/v1/report', payload: '{ not json', headers: { 'content-type': 'application/json' },
    })
    expect(answer(res)).toEqual(NO_KEY)
  })

  test('opens no route for people', async () => {
    const { app, make } = await setUp()
    const { key } = await make()
    expect((await app.inject({ url: '/api/v1/me', headers: bearer(key) })).statusCode).toBe(401)
  })

  test('is what report asks for: a sign-in cookie does not open it', async () => {
    const { app, ana } = await setUp()
    expect(answer(await report(app, { cookie: ana.cookie }))).toEqual(NO_KEY)
  })

  test('more than 600 reports a minute with one key give 429', async () => {
    const { app, make } = await setUp()
    const { key } = await make()
    const other = await make()
    const send = (k: string, remoteAddress: string) =>
      app.inject({ method: 'POST', url: '/api/v1/report', payload: REPORT, headers: bearer(k), remoteAddress })
    for (let i = 0; i < 600; i++) expect((await send(key, '10.0.0.1')).statusCode).toBe(200)
    const res = await send(key, '10.0.0.2') // from wherever it comes
    expect(answer(res)).toEqual([429, { error: 'Too many tries. Wait a minute and try again' }])
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0)
    expect((await send(other.key, '10.0.0.1')).statusCode).toBe(200)
  })

  test('more than 120 Epic checks a minute with one key give 429', async () => {
    const { app, make } = await setUp()
    const { key } = await make()
    const check = () => app.inject({
      method: 'POST', url: '/api/v1/epic-check', headers: bearer(key),
      payload: { v: 1, scope: 'everything', project: { id: 'p1', name: 'Lantern' }, key: 'LAMP-4-05', sessionId: 's1' },
    })
    for (let i = 0; i < 120; i++) expect((await check()).statusCode).toBe(200)
    expect((await check()).statusCode).toBe(429)
    expect((await report(app, bearer(key))).statusCode).toBe(200) // reports are counted by themselves
  })

  test('the 11th try without a valid key from one address gives 429', async () => {
    const { app, make } = await setUp()
    const { key } = await make()
    const send = (headers: Record<string, string>, remoteAddress: string) =>
      app.inject({ method: 'POST', url: '/api/v1/report', payload: REPORT, headers, remoteAddress })
    // A new wrong key each time changes nothing.
    for (let i = 0; i < 10; i++) expect((await send(i ? bearer(`wbk_${i}`) : {}, '10.0.0.1')).statusCode).toBe(401)
    const res = await send(bearer('wbk_again'), '10.0.0.1')
    expect(res.statusCode).toBe(429)
    expect(res.headers['retry-after']).toBeDefined()
    expect((await send({}, '10.0.0.2')).statusCode).toBe(401)
    expect((await send(bearer(key), '10.0.0.1')).statusCode).toBe(200) // the right key counts for itself
  })

  test('that is revoked while the body arrives gives 401', async () => {
    const db = memoryDb()
    const ana = addPerson(db)
    const { app } = await startApp({ db })
    const { id, key } = createKey(db, ana, 'workstation', 0)
    const body = new Readable({
      read() {
        db.prepare('UPDATE api_key SET revoked = 1 WHERE id = ?').run(id)
        this.push(JSON.stringify(REPORT))
        this.push(null)
      },
    })
    const res = await app.inject({
      method: 'POST', url: '/api/v1/report', payload: body,
      headers: { ...bearer(key), 'content-type': 'application/json' },
    })
    expect(answer(res)).toEqual(NO_KEY)
    expect(db.prepare('SELECT count(*) AS n FROM reporter').get()!.n).toBe(0)
  })
})
