import { scrypt } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { connect } from 'node:net'
import { describe, expect, test, vi } from 'vitest'
import { buildApp } from '../../server/app.ts'
import { readConfig } from '../../server/config.ts'
import { adminOnly, requireAdmin, requirePerson } from '../../server/signin.ts'
import { memoryDb, post, signedIn, startApp } from '../helpers.ts'

// The real scrypt, counted: how many password hashes a request computes.
vi.mock('node:crypto', async (original) => {
  const real = await original<typeof import('node:crypto')>()
  return { ...real, scrypt: vi.fn(real.scrypt) }
})

const ana = { name: 'Ana', email: 'ana@example.com', password: 'correct horse battery', team: false }
const DAY = 24 * 60 * 60 * 1000

type App = Awaited<ReturnType<typeof startApp>>['app']

const codeIn = (lines: string[]) => lines.join('\n').match(/Setup code: ([A-Z2-9]{4}-[A-Z2-9]{4})/)?.[1]
const cookieOf = (res: { cookies: { name: string; value: string }[] }) => `watchbill=${res.cookies[0]!.value}`
const me = (app: App, cookie: string) => app.inject({ url: '/api/v1/me', headers: { cookie } })

async function setUp(o: Parameters<typeof startApp>[0] = {}) {
  const started = await startApp(o)
  const res = await post(started.app, '/api/v1/setup', { ...ana, code: codeIn(started.lines) })
  expect(res.statusCode).toBe(200)
  return { ...started, cookie: cookieOf(res), res }
}

describe('setup', () => {
  test('the first start prints a setup code, and setup works once', async () => {
    const { app, lines } = await startApp()
    const code = codeIn(lines)!
    expect((await post(app, '/api/v1/setup', { ...ana, code: 'AAAA-AAAA' })).statusCode).toBe(403)
    expect((await post(app, '/api/v1/setup', { ...ana, code })).statusCode).toBe(200)
    expect((await post(app, '/api/v1/setup', { ...ana, code })).statusCode).toBe(409)
  })

  test('the code changes with each start until it is used, and is taken in small letters too', async () => {
    const db = memoryDb()
    const first = await startApp({ db })
    const second = await startApp({ db })
    expect(codeIn(second.lines)).not.toBe(codeIn(first.lines))
    const code = codeIn(second.lines)!.toLowerCase().replace('-', '')
    expect((await post(second.app, '/api/v1/setup', { ...ana, code })).statusCode).toBe(200)
    expect(codeIn((await startApp({ db })).lines)).toBeUndefined()
  })

  test('the code holds nothing that looks alike', async () => {
    for (let i = 0; i < 50; i++) expect(codeIn((await startApp()).lines)).not.toMatch(/[01ILOB8S5Z2]/)
  }, 30_000)

  test('the first person is the admin and signed in', async () => {
    const { app, cookie } = await setUp()
    expect((await me(app, cookie)).json()).toEqual({
      id: expect.any(String), email: 'ana@example.com', name: 'Ana', picture: null, gitName: null,
      admin: true, view: 'grid', list: 'next', compactBelow: null, team: false, ways: ['password'],
    })
  })

  test('the choice of a team is kept', async () => {
    const { app, lines } = await startApp()
    const res = await post(app, '/api/v1/setup', { ...ana, team: true, code: codeIn(lines) })
    expect((await me(app, cookieOf(res))).json().team).toBe(true)
  })

  test('two setups at the same moment make one admin', async () => {
    const { app, db, lines } = await startApp()
    const code = codeIn(lines)
    const both = await Promise.all([
      post(app, '/api/v1/setup', { ...ana, code }),
      post(app, '/api/v1/setup', { ...ana, code, email: 'marko@example.com' }),
    ])
    expect(both.map(r => r.statusCode).sort()).toEqual([200, 409])
    expect(db.prepare('SELECT count(*) AS n FROM person').get()!.n).toBe(1)
  })

  test('what is wrong is named with its field', async () => {
    const { app, lines } = await startApp()
    const code = codeIn(lines)
    for (const [change, field, error] of [
      [{ password: 'eleven char' }, 'password', 'The password has to have at least 12 characters'],
      [{ password: 'x'.repeat(201) }, 'password', 'The password can have at most 200 characters'],
      [{ email: 'ana.example.com' }, 'email', 'This is not an e-mail address'],
      [{ name: '   ' }, 'name', 'The name is missing'],
      [{ name: undefined }, 'name', 'The name is missing'],
      [{ name: '' }, 'name', 'The name is missing'],
      [{ name: null }, 'name', 'The name is missing'],
      [{ team: 'yes' }, 'team', 'The choice of a team is not valid'],
      [{ admin: true }, 'admin', 'The field admin is not known'],
    ] as const) {
      const res = await post(app, '/api/v1/setup', { ...ana, code, ...change })
      expect([res.statusCode, res.json()], JSON.stringify(change)).toEqual([400, { error, field }])
    }
  })

  test.each([12, 200])('a password of %i characters is accepted', async (length) => {
    const { app, lines } = await startApp()
    const password = 'x'.repeat(length)
    expect((await post(app, '/api/v1/setup', { ...ana, password, code: codeIn(lines) })).statusCode).toBe(200)
    expect((await post(app, '/api/v1/signin', { email: ana.email, password })).statusCode).toBe(200)
  })

  test('GET start tells what the first page offers', async () => {
    const fresh = await startApp()
    expect((await fresh.app.inject('/api/v1/start')).json()).toEqual({ setup: true, google: false, microsoft: false, versions: [1] })
    const { app } = await setUp({ env: { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's' } })
    expect((await app.inject('/api/v1/start')).json()).toEqual({ setup: false, google: true, microsoft: false, versions: [1] })
  })
})

describe('signing in', () => {
  test('the right password signs in, whatever the case of the address', async () => {
    const { app } = await setUp()
    const res = await post(app, '/api/v1/signin', { email: ' Ana@Example.COM ', password: ana.password })
    expect(res.statusCode).toBe(200)
    expect((await me(app, cookieOf(res))).json().email).toBe('ana@example.com')
  })

  test('a wrong password and an unknown address look alike and cost alike', async () => {
    const { app, db } = await setUp()
    db.prepare("INSERT INTO person (id, email, admin, created) VALUES ('g', 'marko@example.com', 0, 0)").run()
    const tries = []
    for (const email of ['ana@example.com', 'nobody@example.com', 'marko@example.com']) {
      vi.mocked(scrypt).mockClear()
      const res = await post(app, '/api/v1/signin', { email, password: 'wrong password!' })
      tries.push({ status: res.statusCode, body: res.body, hashes: vi.mocked(scrypt).mock.calls.length })
    }
    const same = { status: 401, body: JSON.stringify({ error: 'The e-mail address or the password is wrong' }), hashes: 1 }
    expect(tries).toEqual([same, same, same])
  })

  test.each([
    ['the password was changed', "UPDATE person SET password = 'another'"],
    ['the person was removed', 'DELETE FROM person'],
  ])('no sign-in when %s while the password was checked', async (_what, change) => {
    const { app, db } = await setUp()
    db.exec('DELETE FROM signin')
    const real = (await vi.importActual<typeof import('node:crypto')>('node:crypto')).scrypt as Function
    vi.mocked(scrypt).mockImplementationOnce(((...args: unknown[]) => {
      db.exec(change)
      real(...args)
    }) as typeof scrypt)
    const res = await post(app, '/api/v1/signin', { email: ana.email, password: ana.password })
    expect([res.statusCode, res.json()]).toEqual([401, { error: 'The e-mail address or the password is wrong' }])
    expect(res.cookies).toEqual([])
    expect(db.prepare('SELECT count(*) AS n FROM signin').get()!.n).toBe(0)
  })

  test.each(['signin', 'setup'])('the 11th try at %s within a minute from one address gives 429', async (route) => {
    const { app } = await startApp()
    const tryAt = (remoteAddress: string, forwarded = '') => app.inject({
      method: 'POST', url: `/api/v1/${route}`, payload: {}, remoteAddress, headers: { 'x-forwarded-for': forwarded },
    })
    // X-Forwarded-For is not believed unless TRUST_PROXY is on, so a new one each time changes nothing.
    for (let i = 0; i < 10; i++) expect((await tryAt('10.0.0.1', `10.1.0.${i}`)).statusCode).toBe(400)
    const eleventh = await tryAt('10.0.0.1', '10.1.0.99')
    expect([eleventh.statusCode, eleventh.json()]).toEqual([429, { error: 'Too many tries. Wait a minute and try again' }])
    expect((await tryAt('10.0.0.2')).statusCode).toBe(400)
  })

  test('behind a trusted proxy the limit counts by the address the proxy adds', async () => {
    const { app } = await startApp({ env: { TRUST_PROXY: 'on' } })
    const tryAs = (forwarded: string) => post(app, '/api/v1/signin', {}, { 'x-forwarded-for': forwarded })
    for (let i = 0; i < 10; i++) expect((await tryAs(`10.9.0.${i}, 10.1.0.1`)).statusCode).toBe(400)
    expect((await tryAs('10.9.0.99, 10.1.0.1')).statusCode).toBe(429)
    expect((await tryAs('10.1.0.2')).statusCode).toBe(400)
  })

  test.each([
    ['an address with a port', (i: number) => `10.1.0.1:${5000 + i}`],
    ['no address at all', (i: number) => `unknown-${i}`],
  ])('a forwarded entry that is %s counts by the peer', async (_what, entry) => {
    const { app } = await startApp({ env: { TRUST_PROXY: 'on' } })
    const tryAs = (forwarded: string) => post(app, '/api/v1/signin', {}, { 'x-forwarded-for': forwarded })
    for (let i = 0; i < 10; i++) expect((await tryAs(entry(i))).statusCode).toBe(400)
    expect((await tryAs(entry(10))).statusCode).toBe(429)
    expect((await post(app, '/api/v1/signin', {})).statusCode).toBe(429) // the peer's own count
    expect((await tryAs('10.1.0.2')).statusCode).toBe(400)
  })

  test.each([['http://watch.example.com', undefined], ['https://watch.example.com', true]])(
    'the cookie for %s', async (PUBLIC_URL, secure) => {
      const { res, db } = await setUp({ env: { PUBLIC_URL } })
      const cookie = res.cookies[0]!
      expect(cookie).toMatchObject({ name: 'watchbill', httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 30 * 24 * 60 * 60 })
      expect(cookie.secure).toBe(secure)
      expect(cookie.value).toMatch(/^[\w-]{43}$/)
      expect(db.prepare('SELECT token FROM signin').get()!.token).not.toBe(cookie.value)
    })

  test('what a page asks that nobody looks at does not renew it', async () => {
    let now = Date.parse('2026-12-31T10:00:00Z')
    const { app } = await startApp({ now: () => now })
    const { cookie } = signedIn(app, 'Ana')
    const get = (url: string, unseen = true) =>
      app.inject({ url, headers: { cookie, ...(unseen && { 'x-watchbill-unseen': '1' }) } })
    for (let day = 0; day < 29; day++) {
      now += DAY
      for (const url of ['/api/v1/wall', '/api/v1/me']) {
        const res = await get(url)
        expect([res.statusCode, res.headers['set-cookie']]).toEqual([200, undefined])
      }
    }
    now += DAY
    expect((await get('/api/v1/wall')).statusCode).toBe(401)
    expect((await get('/api/v1/wall', false)).statusCode).toBe(401)
  })

  test('a sign-in lasts 30 days and is renewed by use', async () => {
    let now = 1000
    const { app, cookie } = await setUp({ now: () => now })
    expect((await me(app, cookie)).cookies).toEqual([])
    now += 29 * DAY
    const used = await me(app, cookie)
    expect(used.statusCode).toBe(200)
    expect(used.cookies[0]).toMatchObject({ name: 'watchbill', value: cookie.split('=')[1], maxAge: 30 * 24 * 60 * 60 })
    now += 29 * DAY
    expect((await me(app, cookie)).statusCode).toBe(200)
    now += 30 * DAY
    expect((await me(app, cookie)).statusCode).toBe(401)
  })

  test('signing out ends that sign-in and no other', async () => {
    let now = 1000
    const { app, cookie } = await setUp({ now: () => now })
    const other = cookieOf(await post(app, '/api/v1/signin', { email: ana.email, password: ana.password }))
    now += 2 * DAY // so that the sign-out also renews: the cleared cookie has to win
    const res = await post(app, '/api/v1/signout', undefined, { cookie })
    expect(res.statusCode).toBe(200)
    expect(res.cookies).toHaveLength(1)
    expect(res.cookies[0]).toMatchObject({ name: 'watchbill', value: '' })
    expect((await me(app, cookie)).statusCode).toBe(401)
    expect((await me(app, other)).statusCode).toBe(200)
    expect((await post(app, '/api/v1/signout')).statusCode).toBe(200)
  })
})

describe('me', () => {
  test('no sign-in gives 401', async () => {
    const { app } = await startApp()
    for (const res of [await app.inject('/api/v1/me'), await me(app, 'watchbill=nonsense')]) {
      expect([res.statusCode, res.json()]).toEqual([401, { error: 'Sign in first' }])
    }
  })

  test('requirePerson answers 401, requireAdmin 401 and 403', async () => {
    const db = memoryDb()
    const app = buildApp({ db, config: readConfig({ PUBLIC_URL: 'http://watchbill.example.com' }), log: () => {} })
    app.get('/person', req => requirePerson(req).name)
    app.get('/admin', req => requireAdmin(req).name)
    const as = (url: string, cookie = '') => app.inject({ url, headers: { cookie } })
    const marko = signedIn(app, 'Marko')
    const boss = signedIn(app, { name: 'Ana', admin: true })
    expect((await as('/person')).statusCode).toBe(401)
    expect((await as('/admin')).statusCode).toBe(401)
    expect((await as('/person', marko.cookie)).body).toBe('Marko')
    expect((await as('/admin', marko.cookie)).statusCode).toBe(403)
    expect((await as('/admin', boss.cookie)).body).toBe('Ana')
  })

  test('name, picture, Git name and view can be changed, each alone', async () => {
    const { app, cookie } = await setUp()
    const put = (payload: object) => app.inject({ method: 'PUT', url: '/api/v1/me', headers: { cookie }, payload })
    const changed = { picture: 'https://example.com/ana.png', gitName: 'ana', view: 'needs-me' }
    expect((await put(changed)).json()).toMatchObject({ ...changed, name: 'Ana' })
    expect((await put({ name: ' Ana B ' })).json()).toMatchObject({ ...changed, name: 'Ana B' })
    expect((await put({ gitName: ' ', picture: null })).json())
      .toMatchObject({ name: 'Ana B', gitName: null, picture: null, view: 'needs-me' })
    for (const view of ['grid', 'paper', 'project', 'team']) expect((await put({ view })).statusCode).toBe(200)
    for (const list of ['context', 'next']) expect((await put({ list })).json()).toMatchObject({ view: 'team', list })
  })

  test('the size below which Claude should not compact is kept, taken away, and told to nobody else', async () => {
    const { app, cookie } = await setUp()
    const put = (payload: object) => app.inject({ method: 'PUT', url: '/api/v1/me', headers: { cookie }, payload })
    expect((await put({ compactBelow: 1_000_000 })).json()).toMatchObject({ compactBelow: 1_000_000, name: 'Ana' })
    expect((await put({ view: 'paper' })).json()).toMatchObject({ compactBelow: 1_000_000, view: 'paper' })
    const boss = signedIn(app, { name: 'Boss', admin: true })
    for (const url of ['/api/v1/people', '/api/v1/wall', '/api/v1/projects'])
      expect((await app.inject({ url, headers: { cookie: boss.cookie } })).body, url).not.toMatch(/compact|1000000/i)
    for (const compactBelow of [99_999, 100_000_001, 400_000.5, '1M', -1]) {
      const res = await put({ compactBelow })
      expect([res.statusCode, res.json().field], String(compactBelow)).toEqual([400, 'compactBelow'])
    }
    expect((await put({ compactBelow: null })).json()).toMatchObject({ compactBelow: null })
  })

  test('a name cannot be taken away', async () => {
    const { app, cookie } = await setUp()
    for (const name of ['', '   ', '\u0007', null]) {
      const res = await app.inject({ method: 'PUT', url: '/api/v1/me', headers: { cookie }, payload: { name, view: 'paper' } })
      expect([res.statusCode, res.json()], JSON.stringify(name))
        .toEqual([400, { error: 'The name is missing', field: 'name' }])
    }
    expect((await me(app, cookie)).json()).toMatchObject({ name: 'Ana', view: 'grid' })
  })

  test('a picture starts with https:// and is stored as the address reads', async () => {
    const { app, cookie } = await setUp()
    const put = (picture: string) =>
      app.inject({ method: 'PUT', url: '/api/v1/me', headers: { cookie }, payload: { picture } })
    expect((await put('https://Example.com/a b.png')).json().picture).toBe('https://example.com/a%20b.png')
    for (const bad of ['https:example.com/a.png', ' https://example.com/a.png', 'HTTPS://example.com/a.png', 'https://'])
      expect([(await put(bad)).statusCode, bad]).toEqual([400, bad])
    const start = 'https://example.com/'
    expect((await put(start + 'a'.repeat(2000 - start.length))).statusCode).toBe(200)
    // 700 characters as typed, more than 2,000 as stored.
    const res = await put(start + 'ü'.repeat(680))
    expect([res.statusCode, res.json()])
      .toEqual([400, { error: 'The picture can have at most 2000 characters', field: 'picture' }])
  })

  test('without a sign-in, or without the right, the body is not looked at', async () => {
    const config = readConfig({ PUBLIC_URL: 'http://watchbill.example.com' })
    const app = buildApp({ db: memoryDb(), config, log: () => {} })
    app.post('/admin', { ...adminOnly, schema: { body: { type: 'object', required: ['a'] } } }, () => 'in')
    const send = (method: 'PUT' | 'POST', url: string, payload: string, cookie = '') =>
      app.inject({ method, url, payload, headers: { cookie, 'content-type': 'application/json' } })
    const marko = signedIn(app, 'Marko')
    for (const payload of ['{', '{}', '{"admin":true}']) {
      expect((await send('PUT', '/api/v1/me', payload)).statusCode, payload).toBe(401)
      expect((await send('POST', '/admin', payload)).statusCode, payload).toBe(401)
      expect((await send('POST', '/admin', payload, marko.cookie)).statusCode, payload).toBe(403)
    }
  })

  test('what does not fit changes nothing', async () => {
    const { app, cookie } = await setUp()
    const put = (payload: object) => app.inject({ method: 'PUT', url: '/api/v1/me', headers: { cookie }, payload })
    for (const [payload, field] of [
      [{ picture: 'http://example.com/a.png' }, 'picture'],
      [{ picture: 'javascript:alert(1)' }, 'picture'],
      [{ picture: `https://example.com/${'a'.repeat(2000)}` }, 'picture'],
      [{ name: 'x'.repeat(201) }, 'name'],
      [{ name: 7 }, 'name'],
      [{ gitName: 'x'.repeat(201) }, 'gitName'],
      [{ view: 'other' }, 'view'],
      [{ list: 'other' }, 'list'],
      [{ admin: false }, 'admin'],
    ] as const) {
      const res = await put({ view: 'paper', ...payload })
      expect([res.statusCode, res.json().field], JSON.stringify(payload).slice(0, 60)).toEqual([400, field])
    }
    expect((await me(app, cookie)).json()).toMatchObject({ name: 'Ana', view: 'grid', admin: true })
  })
})

describe('every request', () => {
  const csp = "default-src 'self'; img-src 'self' https: data:; frame-ancestors 'none'"

  test('a change asked by another site gives 403', async () => {
    const { app, cookie } = await setUp()
    const signOut = (headers: Record<string, string>) => post(app, '/api/v1/signout', undefined, headers)
    const others: Record<string, string>[] = [{ origin: 'https://evil.example.com' }, { origin: 'null' },
      { origin: 'https://watchbill.example.com' }, { 'sec-fetch-site': 'cross-site' }]
    for (const headers of others) {
      const res = await signOut({ cookie, ...headers })
      expect([res.statusCode, res.json()], JSON.stringify(headers)).toEqual([403, { error: 'Another site may not do this' }])
    }
    expect((await me(app, cookie)).statusCode).toBe(200)
    expect((await signOut({ cookie, origin: 'http://watchbill.example.com', 'sec-fetch-site': 'same-origin' })).statusCode).toBe(200)
    // Reading is not a change.
    expect((await app.inject({ url: '/api/v1/start', headers: { origin: 'https://evil.example.com' } })).statusCode).toBe(200)
  })

  test('every answer carries the content security policy', async () => {
    const { app } = await startApp()
    for (const res of [
      await app.inject('/api/v1/start'), await app.inject('/api/v1/me'), await app.inject('/nothing'),
      await app.inject('/api/%zz'), await post(app, '/api/v1/signin', {}, { origin: 'https://evil.example.com' }),
    ]) expect(res.headers['content-security-policy']).toBe(csp)
  })

  test('what Fastify refuses is answered in the same shape', async () => {
    const { app } = await startApp()
    const raw = (payload: string, type = 'application/json') =>
      app.inject({ method: 'POST', url: '/api/v1/signin', headers: { 'content-type': type }, payload })
    for (const [res, status, error] of [
      [await app.inject('/api/nothing'), 404, 'Not found'],
      [await app.inject('/api/%zz'), 400, 'The request is not valid'],
      [await raw('{'), 400, 'The request is not valid'],
      [await raw('null'), 400, 'The request is not valid'],
      [await raw('x', 'application/x-other'), 415, 'The request is not valid'],
      [await raw(`"${'x'.repeat(2_000_000)}"`), 413, 'The request is too large'],
    ] as const) expect([res.statusCode, res.json()]).toEqual([status, { error }])
  })

  test.each([
    ['null', null],
    ['undefined', undefined],
    ['an error with a status of its own', Object.assign(new Error('upstream'), { statusCode: 404 })],
    ['an object with a status of its own', { statusCode: 400, code: 'ERR_OTHER' }],
  ])('a thrown %s is unexpected', async (_what, thrown) => {
    const lines: string[] = []
    const config = readConfig({ PUBLIC_URL: 'http://watchbill.example.com' })
    const app = buildApp({ db: memoryDb(), config, log: line => lines.push(line) })
    app.get('/broken', async () => { throw thrown })
    const res = await app.inject('/broken')
    expect([res.statusCode, res.json()]).toEqual([500, { error: 'Something went wrong' }])
    expect(lines.join('\n')).toContain('GET /broken')
  })

  test.each([
    ['a length', 'content-length: 1000'], ['chunks', 'transfer-encoding: chunked'],
  ])('a connection that drops while a body with %s is on its way is no fault of the server', async (_what, header) => {
    const { app, lines } = await startApp()
    const arrived = new Promise<IncomingMessage>(done => app.server.once('request', done))
    const { port } = new URL(await app.listen({ port: 0, host: '127.0.0.1' }))
    const before = lines.length
    const socket = connect(Number(port), '127.0.0.1')
    socket.write(`POST /api/v1/signin HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\n${header}\r\n\r\n3\r\n{"e`)
    const req = await arrived
    const gone = new Promise(done => req.on('close', done))
    socket.destroy()
    await gone
    await new Promise(setImmediate)
    expect(lines.slice(before)).toEqual([])
    await app.close()
  })

  test('an unexpected error goes to the log and not into the answer', async () => {
    const lines: string[] = []
    const config = readConfig({ PUBLIC_URL: 'http://watchbill.example.com' })
    const app = buildApp({ db: memoryDb(), config, log: line => lines.push(line) })
    app.get('/broken/:token', () => { throw new Error('the database is gone') })
    const res = await app.inject('/broken/secret-token')
    expect([res.statusCode, res.json()]).toEqual([500, { error: 'Something went wrong' }])
    expect(lines.join('\n')).toContain('GET /broken/:token')
    expect(lines.join('\n')).toContain('the database is gone')
    expect(lines.join('\n')).not.toContain('secret-token')
  })
})
