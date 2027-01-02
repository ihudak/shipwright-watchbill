import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { post, signedIn, startApp } from '../helpers.ts'

const folders: string[] = []
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true }) })

// A folder as the build leaves it.
function built(): string {
  const dist = mkdtempSync(join(tmpdir(), 'watchbill-dist-'))
  folders.push(dist)
  mkdirSync(join(dist, 'assets'))
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>Watchbill</title>')
  writeFileSync(join(dist, 'assets', 'index-B1x2y3z4.js'), 'export {}')
  return dist
}
const missing = join(tmpdir(), 'watchbill-no-such-folder')

test('the page is served for every path outside /api, and asked for again each time', async () => {
  const { app } = await startApp({ pages: built() })
  for (const path of ['/', '/index.html', '/people', '/invitation/abc.def', '/signin?error=denied', '/apiary']) {
    const res = await app.inject(path)
    expect([res.statusCode, res.headers['content-type'], res.headers['cache-control']], path)
      .toEqual([200, 'text/html; charset=utf-8', 'private, no-cache'])
    expect(res.body).toContain('<title>Watchbill</title>')
    expect(res.headers['content-security-policy']).toContain("default-src 'self'")
  }
})

test('a file with a hash in its name is kept for a year, by the browser alone', async () => {
  const { app } = await startApp({ pages: built() })
  const res = await app.inject('/assets/index-B1x2y3z4.js')
  expect([res.statusCode, res.body]).toEqual([200, 'export {}'])
  // Any answer can renew the sign-in, and a cache that others share must not keep that cookie.
  expect(res.headers['cache-control']).toBe('private, max-age=31536000, immutable')
})

test.each([['built', built], ['not built', () => missing]])(
  'a path under /api that is not there is answered in JSON, pages %s', async (_what, pages) => {
    const { app } = await startApp({ pages: pages() })
    for (const res of [
      await app.inject('/api'), await app.inject('/api/'), await app.inject('/api?x=1'),
      await app.inject('/api/v1/nothing'), await app.inject('/api/v1/signin'), await post(app, '/api/v1/nothing', {}),
    ]) expect([res.statusCode, res.json()]).toEqual([404, { error: 'Not found' }])
  })

test('only a request for a page gets the page', async () => {
  const { app } = await startApp({ pages: built() })
  const res = await post(app, '/people', {})
  expect([res.statusCode, res.json()]).toEqual([404, { error: 'Not found' }])
  expect((await app.inject({ method: 'HEAD', url: '/people' })).statusCode).toBe(200)
})

test('nothing outside the folder is served', async () => {
  const { app } = await startApp({ pages: join(built(), 'assets') })
  for (const path of ['/../index.html', '/%2e%2e/index.html', '/..%2findex.html'])
    expect((await app.inject(path)).body).not.toContain('Watchbill')
})

test('without built pages one line says what to run', async () => {
  const { app } = await startApp({ pages: missing })
  for (const path of ['/', '/people']) {
    const res = await app.inject(path)
    expect([res.statusCode, res.headers['content-type']]).toEqual([503, 'text/plain; charset=utf-8'])
    expect(res.body).toBe('The pages are not built. Run npm run build and start the server again.\n')
  }
  expect((await app.inject('/api/v1/start')).statusCode).toBe(200)
})

test('a missing file under /assets/ is 404 and not the page', async () => {
  const { app } = await startApp({ pages: built() })
  for (const path of ['/assets/index-old.js', '/assets/', '/assets/more/x.css?v=1']) {
    const res = await app.inject(path)
    expect([res.statusCode, res.json(), res.headers['cache-control']], path)
      .toEqual([404, { error: 'Not found' }, 'private, no-cache'])
  }
  expect((await app.inject('/assets')).statusCode).toBe(200) // no file is asked for
})

test('nothing under /api may be stored, errors too', async () => {
  const { app } = await startApp({ pages: built() })
  const { cookie } = signedIn(app, 'Ana')
  for (const [res, status] of [
    [await app.inject('/api/v1/start'), 200],
    [await app.inject({ url: '/api/v1/wall', headers: { cookie } }), 200],
    [await app.inject('/api/v1/wall'), 401],
    [await app.inject('/api/v1/nothing'), 404],
    [await app.inject('/%61pi/v1/start'), 200], // the same route, written another way
    [await app.inject('/api/v1/%'), 400], // refused before any hook
    [await post(app, '/api/v1/signin', { email: 'x' }), 400],
    [await post(app, '/api/v1/signin', {}, { origin: 'http://other.example.com' }), 403],
  ] as const) expect([res.statusCode, res.headers['cache-control']]).toEqual([status, 'no-store'])
})

test('an answer that sets the sign-in cookie is for this browser alone, and is not stored', async () => {
  let now = Date.parse('2026-12-31T10:00:00Z')
  const { app } = await startApp({ pages: built(), now: () => now })
  let n = 0
  for (const url of ['/api/v1/me', '/api/v1/nothing', '/api/v1/start']) {
    const { cookie } = signedIn(app, `Person${n++}`)
    now += 2 * 24 * 60 * 60 * 1000 // a sign-in in use is renewed
    const res = await app.inject({ url, headers: { cookie } })
    expect(res.headers['set-cookie'], url).toContain('watchbill=')
    expect(res.headers['cache-control'], url).toBe('private, no-store')
  }
  // What the page then asks renews it, and no load of its files: a page in the background also loads itself.
  for (const url of ['/', '/a/page', '/assets/gone.js', '/assets/index-B1x2y3z4.js']) {
    const { cookie } = signedIn(app, `Person${n++}`)
    now += 2 * 24 * 60 * 60 * 1000
    expect((await app.inject({ url, headers: { cookie } })).headers['set-cookie'], url).toBeUndefined()
  }
})

test('each answer under /api says which version the server is, which is another where the pages are', async () => {
  const dist = built()
  const version = async (pages: string, url = '/api/v1/start') => {
    const { app } = await startApp({ pages })
    return (await app.inject(url)).headers['x-watchbill-version']
  }
  const one = await version(dist)
  expect(one).toMatch(/^[0-9a-f]{12}$/)
  expect([await version(dist), await version(dist, '/api/v1/wall'), await version(dist, '/api/v1/nothing')]).toEqual([one, one, one])
  expect(await version(dist, '/')).toBeUndefined()
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>Watchbill</title><script src="/assets/index-other.js"></script>')
  expect(await version(dist)).not.toBe(one)
  expect(await version(missing)).toMatch(/^[0-9a-f]{12}$/)
})
