import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { post, startApp } from '../helpers.ts'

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
      .toEqual([200, 'text/html; charset=utf-8', 'no-cache'])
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
