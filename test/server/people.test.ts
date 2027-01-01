import { execFile } from 'node:child_process'
import { scrypt } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { type IncomingMessage, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { dbFile, readConfig } from '../../server/config.ts'
import { openDb } from '../../server/db.ts'
import { acceptInvitation, insertPerson, setTeam } from '../../server/people.ts'
import { hashPassword } from '../../server/secrets.ts'
import { post, signedIn, startApp } from '../helpers.ts'

// The real scrypt, so that one test can act while a password is checked.
vi.mock('node:crypto', async (original) => {
  const real = await original<typeof import('node:crypto')>()
  return { ...real, scrypt: vi.fn(real.scrypt) }
})

const DAY = 24 * 60 * 60 * 1000
const PASSWORD = 'correct horse battery'
const GONE = [410, { error: 'This link does not work any more. Ask for a new one' }]
const ONE_PERSON = [409, { error: 'This server is for one person' }]
const LAST_ADMIN = [409, { error: 'This is the last admin. Make somebody else an admin first' }]

type App = Awaited<ReturnType<typeof startApp>>['app']
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
type Answer = { statusCode: number; json: () => any }

const answer = (res: Answer) => [res.statusCode, res.json()]
const cookieOf = (res: { cookies: { name: string; value: string }[] }) => `watchbill=${res.cookies[0]!.value}`
const send = (app: App, cookie: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url, payload, headers: { cookie } })
const me = (app: App, cookie: string) => send(app, cookie, 'GET', '/api/v1/me')
const count = (app: App, table: string) => app.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n

// A server for a team with one admin, Ana, and a clock that the test moves.
async function team() {
  const clock = { now: 1_000_000 }
  const { app, db } = await startApp({ now: () => clock.now })
  setTeam(db, true)
  const ana = signedIn(app, { name: 'Ana', admin: true })
  const as = (method: Method, url: string, payload?: object) => send(app, ana.cookie, method, url, payload)

  // The token of the link in an answer.
  const tokenOf = (res: Answer) => {
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200)
    const [, token] = /^http:\/\/watchbill\.example\.com\/invitation\/([\w-]{43})$/.exec(res.json().link)!
    return token!
  }
  const invite = async (email = 'marko@example.com', name?: string | null) =>
    tokenOf(await as('POST', '/api/v1/invitations', { email, name }))
  const reset = async (id: string) => tokenOf(await as('POST', `/api/v1/people/${id}/reset`))
  const open = (token: string) => app.inject(`/api/v1/invitations/${token}`)
  const accept = (token: string, body: object = { name: 'Marko', password: PASSWORD }) =>
    post(app, `/api/v1/invitations/${token}`, body)
  return { app, db, clock, ana, as, invite, reset, open, accept }
}

describe('an invitation', () => {
  test('makes a person who is no admin and is signed in, once', async () => {
    const { app, db, invite, open, accept } = await team()
    const token = await invite(' Marko@Example.com ')
    expect(answer(await open(token))).toEqual([200, { kind: 'invite', email: 'marko@example.com' }])
    expect(answer(await open(token))).toEqual([200, { kind: 'invite', email: 'marko@example.com' }])
    expect(db.prepare('SELECT token FROM invitation').get()!.token).not.toBe(token)

    const res = await accept(token)
    expect(res.statusCode).toBe(200)
    expect((await me(app, cookieOf(res))).json()).toMatchObject({ email: 'marko@example.com', name: 'Marko', admin: false })
    expect((await post(app, '/api/v1/signin', { email: 'marko@example.com', password: PASSWORD })).statusCode).toBe(200)

    expect(answer(await open(token))).toEqual(GONE)
    expect(answer(await accept(token))).toEqual(GONE)
    expect(count(app, 'person')).toBe(2)
  })

  test('works for 7 days', async () => {
    const { clock, invite, open, accept } = await team()
    const token = await invite()
    clock.now += 7 * DAY - 1
    expect((await open(token)).statusCode).toBe(200)
    clock.now += 1
    expect(answer(await open(token))).toEqual(GONE)
    expect(answer(await accept(token))).toEqual(GONE)
    expect(answer(await open('unknown'))).toEqual(GONE)
    expect(answer(await accept('unknown'))).toEqual(GONE)
  })

  test('needs a name: the one typed, or else the one the admin gave', async () => {
    const { app, invite, open, accept } = await team()
    const bare = await invite()
    for (const body of [{ password: PASSWORD }, { password: PASSWORD, name: '  ' }, { password: PASSWORD, name: null }])
      expect(answer(await accept(bare, body))).toEqual([400, { error: 'The name is missing', field: 'name' }])
    expect((await open(bare)).statusCode).toBe(200)

    const named = await invite('bo@example.com', ' Bo ')
    expect((await open(named)).json()).toEqual({ kind: 'invite', email: 'bo@example.com', name: 'Bo' })
    const res = await accept(named, { password: PASSWORD, name: '' })
    expect((await me(app, cookieOf(res))).json().name).toBe('Bo')

    const other = await invite('cy@example.com', 'Cy')
    const typed = await accept(other, { password: PASSWORD, name: ' Cyrus ' })
    expect((await me(app, cookieOf(typed))).json().name).toBe('Cyrus')
  })

  test('takes a password of 12 to 200 characters', async () => {
    const { invite, accept } = await team()
    const res = await accept(await invite(), { name: 'Marko', password: 'eleven char' })
    expect(answer(res)).toEqual([400, { error: 'The password has to have at least 12 characters', field: 'password' }])
  })

  test('two who open one link at the same moment make one account', async () => {
    const { app, invite, accept } = await team()
    const token = await invite()
    const both = await Promise.all([accept(token), accept(token)])
    expect(both.map(r => r.statusCode).sort()).toEqual([200, 410])
    expect(count(app, 'person')).toBe(2)
  })

  test('for an address that is there already gives 409', async () => {
    const { as } = await team()
    expect(answer(await as('POST', '/api/v1/invitations', { email: 'ANA@example.com' })))
      .toEqual([409, { error: 'There is a person with this address already', field: 'email' }])
    expect(answer(await as('POST', '/api/v1/invitations', { email: 'ana' })))
      .toEqual([400, { error: 'This is not an e-mail address', field: 'email' }])
  })

  test('gives 409 when its address got a person meanwhile', async () => {
    const { db, invite, accept } = await team()
    const token = await invite()
    insertPerson(db, { email: 'marko@example.com', name: 'Marko', admin: false, password: null }, 0)
    vi.mocked(scrypt).mockClear()
    expect((await accept(token)).statusCode).toBe(409)
    expect(scrypt).not.toHaveBeenCalled() // refused before the cost of a hash
  })

  test('gives 409 when its address got a person while the password was hashed', async () => {
    const { app, db, invite, accept } = await team()
    const token = await invite()
    const real = (await vi.importActual<typeof import('node:crypto')>('node:crypto')).scrypt as Function
    vi.mocked(scrypt).mockImplementationOnce(((...args: unknown[]) => {
      insertPerson(db, { email: 'marko@example.com', name: 'Marko', admin: false, password: null }, 0)
      real(...args)
    }) as typeof scrypt)
    expect((await accept(token)).statusCode).toBe(409)
    expect(count(app, 'person')).toBe(2)
  })

  test('to the same address replaces the one before', async () => {
    const { app, invite, open } = await team()
    const first = await invite()
    const other = await invite('bo@example.com')
    const second = await invite('MARKO@example.com')
    expect(answer(await open(first))).toEqual(GONE)
    expect((await open(second)).statusCode).toBe(200)
    expect((await open(other)).statusCode).toBe(200)
    expect(count(app, 'invitation')).toBe(2)
  })

  test('says whether it ends a link that still worked, and so does a reset', async () => {
    const { app, ana, as, invite, accept, reset } = await team()
    let now = app.now()
    const bo = signedIn(app, 'Bo')
    const more = { invite: '/api/v1/invitations', reset: `/api/v1/people/${bo.id}/reset` }
    const replaced = async (kind: keyof typeof more) =>
      (await as('POST', more[kind], kind === 'invite' ? { email: 'Cy@example.com' } : undefined)).json().replaced
    await invite('di@example.com')
    await reset(ana.id)
    for (const kind of ['invite', 'reset'] as const) {
      expect([await replaced(kind), await replaced(kind)], kind).toEqual([false, true])
      app.db.prepare('UPDATE invitation SET expires = ?').run(now)
      expect(await replaced(kind), `${kind}, too old`).toBe(false)
    }
    await accept(await reset(bo.id))
    expect(await replaced('reset')).toBe(false)
  })

  test('can be taken back', async () => {
    const { as, invite, open } = await team()
    const token = await invite()
    const [{ id }] = (await as('GET', '/api/v1/people')).json().invitations
    expect((await as('DELETE', `/api/v1/invitations/${id}`)).statusCode).toBe(200)
    expect(answer(await open(token))).toEqual(GONE)
    expect(answer(await as('DELETE', `/api/v1/invitations/${id}`)))
      .toEqual([404, { error: 'This invitation is not there' }])
  })

  test('the 11th try at accepting within a minute gives 429', async () => {
    const { accept } = await team()
    // Another token each time: the tries are counted by who asks, not by the link.
    for (let i = 0; i < 10; i++) expect((await accept(`unknown-${i}`)).statusCode).toBe(410)
    expect((await accept('unknown-10')).statusCode).toBe(429)
  })
})

describe('accepting with an account', () => {
  const account = { issuer: 'https://accounts.example.com', subject: '42', email: 'Marko@Example.com' }

  test('ties the account to the new person', async () => {
    const { app, db, clock, as, invite } = await team()
    const person = await acceptInvitation(db, await invite(), account, 'Marko', clock.now)
    expect(person).toMatchObject({ email: 'marko@example.com', name: 'Marko', admin: false })
    expect(db.prepare('SELECT issuer, subject, person FROM identity').get())
      .toEqual({ issuer: account.issuer, subject: '42', person: person.id })
    expect((await as('GET', '/api/v1/people')).json().people[1].ways).toEqual([account.issuer])
    expect(count(app, 'signin')).toBe(1) // the caller signs in
  })

  test('with another address gives 403 and ties nothing', async () => {
    const { app, db, clock, invite, open } = await team()
    const token = await invite('ana.b@example.com', 'Ana B')
    await expect(acceptInvitation(db, token, account, undefined, clock.now))
      .rejects.toMatchObject({ statusCode: 403, message: 'This invitation is for ana.b@example.com' })
    expect([count(app, 'person'), count(app, 'identity')]).toEqual([1, 0])
    expect((await open(token)).statusCode).toBe(200)
  })

  test('that is tied to somebody already gives 409', async () => {
    const { db, clock, ana, invite } = await team()
    db.prepare('INSERT INTO identity (issuer, subject, person) VALUES (?, ?, ?)').run(account.issuer, '42', ana.id)
    await expect(acceptInvitation(db, await invite(), account, 'Marko', clock.now))
      .rejects.toMatchObject({ statusCode: 409 })
  })

  test('does not work for a reset', async () => {
    const { db, clock, ana, reset } = await team()
    await expect(acceptInvitation(db, await reset(ana.id), { ...account, email: 'ana@example.com' }, undefined, clock.now))
      .rejects.toMatchObject({ statusCode: 400 })
  })
})

describe('a reset', () => {
  async function withMarko() {
    const t = await team()
    const marko = signedIn(t.app, 'Marko')
    t.db.prepare('UPDATE person SET password = ? WHERE id = ?').run(await hashPassword('the old password'), marko.id)
    const signIn = (password: string) => post(t.app, '/api/v1/signin', { email: 'marko@example.com', password })
    return { ...t, marko, signIn }
  }

  test('sets the password, ends all sign-ins of that person and signs them in, once', async () => {
    const { app, ana, marko, reset, open, accept, signIn } = await withMarko()
    const other = cookieOf(await signIn('the old password'))
    const token = await reset(marko.id)
    expect(answer(await open(token))).toEqual([200, { kind: 'reset', email: 'marko@example.com', name: 'Marko' }])

    const res = await accept(token, { password: PASSWORD, name: 'Somebody' })
    expect(res.statusCode).toBe(200)
    expect((await me(app, cookieOf(res))).json()).toMatchObject({ id: marko.id, name: 'Marko' })
    for (const cookie of [marko.cookie, other]) expect((await me(app, cookie)).statusCode).toBe(401)
    expect((await me(app, ana.cookie)).statusCode).toBe(200)
    expect((await signIn('the old password')).statusCode).toBe(401)
    expect((await signIn(PASSWORD)).statusCode).toBe(200)

    expect(answer(await open(token))).toEqual(GONE)
    expect(answer(await accept(token, { password: PASSWORD }))).toEqual(GONE)
  })

  test('ends the links that this person made, and no others, once it is done', async () => {
    const { app, db, ana, marko, invite, reset, open, accept } = await withMarko()
    db.prepare('UPDATE person SET admin = 1 WHERE id = ?').run(marko.id)
    const byMarko = async (url: string, body?: object) =>
      (await send(app, marko.cookie, 'POST', url, body)).json().link.split('/').at(-1) as string
    const markos = [
      await byMarko('/api/v1/invitations', { email: 'cy@example.com' }),
      await byMarko(`/api/v1/people/${ana.id}/reset`),
    ]
    const anas = [await invite('di@example.com'), await reset(signedIn(app, 'Bo').id)]
    const token = await reset(marko.id)
    for (const each of [...markos, ...anas]) expect((await open(each)).statusCode).toBe(200)
    expect((await accept(token, { password: PASSWORD })).json()).toEqual({ ok: true, admin: true })
    for (const each of markos) expect(answer(await open(each))).toEqual(GONE)
    for (const each of anas) expect((await open(each)).statusCode).toBe(200)
  })

  test('works for 1 day', async () => {
    const { clock, marko, reset, open, accept } = await withMarko()
    const token = await reset(marko.id)
    clock.now += DAY - 1
    expect((await open(token)).statusCode).toBe(200)
    clock.now += 1
    expect(answer(await open(token))).toEqual(GONE)
    expect(answer(await accept(token, { password: PASSWORD }))).toEqual(GONE)
  })

  test('stops a sign-in with the old password that is still being checked', async () => {
    const { db, clock, marko, reset, signIn, app } = await withMarko()
    const token = await reset(marko.id)
    const real = (await vi.importActual<typeof import('node:crypto')>('node:crypto')).scrypt as Function
    vi.mocked(scrypt).mockImplementationOnce(((...args: unknown[]) => {
      // The reset is done first, and then the old password is checked.
      void acceptInvitation(db, token, { password: PASSWORD }, undefined, clock.now).then(() => real(...args))
    }) as typeof scrypt)
    const res = await signIn('the old password')
    expect([res.statusCode, res.cookies]).toEqual([401, []])
    expect(count(app, 'signin')).toBe(1) // Ana's
  })

  test('a new link ends the older ones of that person, and using it leaves none', async () => {
    const { app, marko, ana, reset, open, accept } = await withMarko()
    const anas = await reset(ana.id)
    const first = await reset(marko.id)
    const second = await reset(marko.id)
    const third = await reset(marko.id)
    for (const token of [first, second]) {
      expect(answer(await open(token))).toEqual(GONE)
      expect(answer(await accept(token, { password: PASSWORD }))).toEqual(GONE)
    }
    expect((await accept(third, { password: PASSWORD })).statusCode).toBe(200)
    for (const token of [first, second, third]) expect(answer(await open(token))).toEqual(GONE)
    expect((await open(anas)).statusCode).toBe(200)
    // A link that was used stays in the table, and the next one does not touch it.
    await reset(marko.id)
    expect(count(app, 'invitation')).toBe(3)
  })

  test('for nobody gives 404', async () => {
    const { as } = await team()
    expect(answer(await as('POST', '/api/v1/people/nobody/reset'))).toEqual([404, { error: 'This person is not there' }])
  })
})

describe('admins', () => {
  test('the last admin can neither be removed nor lose the role', async () => {
    const { ana, as, app } = await team()
    expect(answer(await as('DELETE', `/api/v1/people/${ana.id}`))).toEqual(LAST_ADMIN)
    expect(answer(await as('PATCH', `/api/v1/people/${ana.id}`, { admin: false }))).toEqual(LAST_ADMIN)
    expect((await as('PATCH', `/api/v1/people/${ana.id}`, { admin: true })).statusCode).toBe(200)
    expect((await me(app, ana.cookie)).json().admin).toBe(true)
  })

  test('with another admin there, one may give up the role', async () => {
    const { app, ana, as } = await team()
    const marko = signedIn(app, 'Marko')
    expect((await as('PATCH', `/api/v1/people/${marko.id}`, { admin: true })).statusCode).toBe(200)
    expect((await as('PATCH', `/api/v1/people/${ana.id}`, { admin: false })).statusCode).toBe(200)
    expect((await as('GET', '/api/v1/people')).statusCode).toBe(403)
    expect(answer(await send(app, marko.cookie, 'PATCH', `/api/v1/people/${marko.id}`, { admin: false })))
      .toEqual(LAST_ADMIN)
  })

  test('or remove themselves', async () => {
    const { app, ana, as } = await team()
    const marko = signedIn(app, { name: 'Marko', admin: true })
    expect((await as('DELETE', `/api/v1/people/${ana.id}`)).statusCode).toBe(200)
    expect((await me(app, ana.cookie)).statusCode).toBe(401)
    expect((await me(app, marko.cookie)).statusCode).toBe(200)
  })

  test('removing a person removes their sign-ins and reset links', async () => {
    const { app, as, reset, open } = await team()
    const marko = signedIn(app, 'Marko')
    const token = await reset(marko.id)
    expect((await as('DELETE', `/api/v1/people/${marko.id}`)).statusCode).toBe(200)
    expect((await me(app, marko.cookie)).statusCode).toBe(401)
    expect(answer(await open(token))).toEqual(GONE)
    expect(count(app, 'invitation')).toBe(0)
    for (const res of [
      await as('DELETE', `/api/v1/people/${marko.id}`), await as('PATCH', `/api/v1/people/${marko.id}`, { admin: true }),
    ]) expect(answer(res)).toEqual([404, { error: 'This person is not there' }])
  })

  test.each([
    ['lost the role', 'PATCH', { admin: false }],
    ['was removed', 'DELETE', undefined],
  ] as const)('the links of an admin end when their maker %s, and no others', async (_what, method, payload) => {
    const { app, ana, as, invite, reset, open } = await team()
    const marko = signedIn(app, { name: 'Marko', admin: true })
    const bo = signedIn(app, 'Bo')
    const byMarko = async (url: string, body?: object) =>
      (await send(app, marko.cookie, 'POST', url, body)).json().link.split('/').at(-1) as string
    const markos = [
      await byMarko('/api/v1/invitations', { email: 'cy@example.com' }),
      await byMarko(`/api/v1/people/${ana.id}/reset`),
    ]
    const anas = [await invite('di@example.com'), await reset(bo.id)]
    for (const token of [...markos, ...anas]) expect((await open(token)).statusCode).toBe(200)
    expect((await as(method, `/api/v1/people/${marko.id}`, payload)).statusCode).toBe(200)
    for (const token of markos) expect(answer(await open(token))).toEqual(GONE)
    for (const token of anas) expect((await open(token)).statusCode).toBe(200)
  })

  test('removing somebody who is no admin leaves the reset links of others', async () => {
    const { app, ana, as, reset, open } = await team()
    const marko = signedIn(app, 'Marko')
    const token = await reset(ana.id)
    expect((await as('PATCH', `/api/v1/people/${marko.id}`, { admin: false })).statusCode).toBe(200)
    expect((await as('DELETE', `/api/v1/people/${marko.id}`)).statusCode).toBe(200)
    expect((await open(token)).statusCode).toBe(200)
  })

  // A request whose headers are in and whose body follows only after the change.
  async function heldOpen(app: App, cookie: string, path: string, payload: object, change: string) {
    await app.listen({ port: 0, host: '127.0.0.1' })
    try {
      const body = JSON.stringify(payload)
      const asked = once(app.server, 'request')
      const req = request({
        host: '127.0.0.1', port: (app.server.address() as AddressInfo).port, method: 'PUT', path,
        headers: { cookie, 'content-type': 'application/json', 'content-length': body.length },
      })
      const answered = once(req, 'response')
      req.flushHeaders()
      await asked
      await new Promise(setImmediate) // the hooks that run before the body are through
      app.db.exec(change)
      req.end(body)
      const [res] = await answered as [IncomingMessage]
      res.resume()
      return res.statusCode
    } finally {
      await app.close()
    }
  }

  test.each([
    ['the role is taken away', 'UPDATE person SET admin = 0', 403],
    ['the person is removed', 'DELETE FROM person', 401],
    ['the sign-in is ended', 'DELETE FROM signin', 401],
    ['the sign-in gets too old', 'UPDATE signin SET expires = 0', 401],
  ])('an admin request held open is refused when %s before its body arrives', async (_what, change, status) => {
    const { app, db, ana } = await team()
    expect(await heldOpen(app, ana.cookie, '/api/v1/settings', { greyDays: 9 }, change)).toBe(status)
    expect(db.prepare("SELECT value FROM setting WHERE name = 'greyDays'").get()).toBeUndefined()
  })

  test('a change of oneself held open is refused when the sign-in is ended before its body arrives', async () => {
    const { app, db } = await team()
    const marko = signedIn(app, 'Marko')
    expect(await heldOpen(app, marko.cookie, '/api/v1/me', { name: 'Somebody' }, 'DELETE FROM signin')).toBe(401)
    expect(db.prepare('SELECT name FROM person WHERE id = ?').get(marko.id)!.name).toBe('Marko')
  })

  test('headers and a whole request have 30 seconds each to arrive, as Node counts them', async () => {
    const { server } = (await team()).app
    expect([server.headersTimeout, server.requestTimeout]).toEqual([30_000, 30_000])
  })

  test('each admin route gives 401 without a sign-in and 403 to a person who is no admin', async () => {
    const { app, ana } = await team()
    const marko = signedIn(app, 'Marko')
    const routes: [Method, string][] = [
      ['GET', '/api/v1/people'], ['POST', '/api/v1/invitations'], ['DELETE', '/api/v1/invitations/x'],
      ['POST', `/api/v1/people/${ana.id}/reset`], ['PATCH', `/api/v1/people/${ana.id}`],
      ['DELETE', `/api/v1/people/${ana.id}`], ['GET', '/api/v1/settings'], ['PUT', '/api/v1/settings'],
    ]
    for (const [method, url] of routes) {
      // A body that fits no route: 401 and 403 come before it is looked at.
      const payload = method === 'GET' ? undefined : { nonsense: true }
      expect((await send(app, '', method, url, payload)).statusCode, `${method} ${url}`).toBe(401)
      expect((await send(app, marko.cookie, method, url, payload)).statusCode, `${method} ${url}`).toBe(403)
    }
  })

  test('the list shows people with their ways to sign in, and the invitations that are still out', async () => {
    const { app, db, clock, ana, as, invite, reset, accept } = await team()
    db.prepare("UPDATE person SET password = 'x', picture = 'https://example.com/ana.png' WHERE id = ?").run(ana.id)
    for (const subject of ['1', '2'])
      db.prepare('INSERT INTO identity (issuer, subject, person) VALUES (?, ?, ?)')
        .run('https://accounts.example.com', subject, ana.id)
    await invite('old@example.com')
    clock.now += 7 * DAY
    await accept(await invite('marko@example.com'))
    await invite('bo@example.com', 'Bo')
    await reset(ana.id)
    const hash = db.prepare("SELECT token FROM invitation WHERE email = 'bo@example.com'").get()!.token

    const res = await as('GET', '/api/v1/people')
    expect(res.json()).toEqual({
      people: [
        {
          id: ana.id, email: 'ana@example.com', name: 'Ana', picture: 'https://example.com/ana.png', admin: true,
          created: '1970-01-01T00:00:00.000Z', ways: ['password', 'https://accounts.example.com'],
        },
        {
          id: expect.any(String), email: 'marko@example.com', name: 'Marko', picture: null, admin: false,
          created: new Date(clock.now).toISOString(), ways: ['password'],
        },
      ],
      invitations: [
        { id: hash, email: 'bo@example.com', name: 'Bo', expires: new Date(clock.now + 7 * DAY).toISOString() },
      ],
    })
    expect(res.body).not.toContain('scrypt$')
    expect(count(app, 'person')).toBe(2)
  })
})

describe('settings', () => {
  test('are read and changed, each alone', async () => {
    const { as } = await team()
    expect(answer(await as('GET', '/api/v1/settings'))).toEqual([200, { team: true, greyDays: 3 }])
    expect(answer(await as('PUT', '/api/v1/settings', { greyDays: 1 }))).toEqual([200, { team: true, greyDays: 1 }])
    expect(answer(await as('PUT', '/api/v1/settings', { team: false }))).toEqual([200, { team: false, greyDays: 1 }])
    expect((await as('PUT', '/api/v1/settings', { greyDays: 30 })).statusCode).toBe(200)
    expect((await as('GET', '/api/v1/settings')).json()).toEqual({ team: false, greyDays: 30 })
  })

  test('greyDays takes 1 to 30', async () => {
    const { as } = await team()
    for (const greyDays of [0, 31, 1.5, '3', null]) {
      const res = await as('PUT', '/api/v1/settings', { team: false, greyDays })
      expect([res.statusCode, res.json().field], String(greyDays)).toEqual([400, 'greyDays'])
    }
    expect((await as('GET', '/api/v1/settings')).json()).toEqual({ team: true, greyDays: 3 })
  })

  test('without a team nobody new gets in, and who is in stays in', async () => {
    const { app, as, invite, reset, open, accept } = await team()
    const marko = signedIn(app, 'Marko')
    const token = await invite('bo@example.com')
    await as('PUT', '/api/v1/settings', { team: false })
    expect(answer(await as('POST', '/api/v1/invitations', { email: 'cy@example.com' }))).toEqual(ONE_PERSON)
    expect(answer(await open(token))).toEqual(ONE_PERSON)
    expect(answer(await accept(token))).toEqual(ONE_PERSON)
    expect((await me(app, marko.cookie)).statusCode).toBe(200)
    expect((await accept(await reset(marko.id), { password: PASSWORD })).statusCode).toBe(200)
  })
})

describe('cli.ts', () => {
  const cli = join(import.meta.dirname, '../../server/cli.ts')
  const dirs: string[] = []
  const closes: (() => unknown)[] = []
  afterEach(async () => {
    for (const close of closes.splice(0)) await close()
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  const run = (env: Record<string, string>, ...args: string[]) =>
    new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      execFile(process.execPath, [cli, ...args], { env: { PATH: process.env.PATH, ...env }, timeout: 4000 },
        (error, stdout, stderr) => resolve({ code: error ? Number(error.code) : 0, stdout, stderr }))
    })

  // A server that runs over a file, with two admins and one person who is none.
  async function running() {
    const dir = mkdtempSync(join(tmpdir(), 'watchbill-'))
    dirs.push(dir)
    const env = { PUBLIC_URL: 'http://watchbill.example.com', DATA_DIR: dir }
    const db = openDb(dbFile(readConfig(env)))
    const { app } = await startApp({ db })
    closes.push(async () => { await app.close(); db.close() })
    insertPerson(db, { email: 'bo@example.com', name: 'Bo', admin: false, password: null }, 1)
    insertPerson(db, { email: 'marko@example.com', name: 'Marko', admin: true, password: null }, 3)
    insertPerson(db, { email: 'ana@example.com', name: 'Ana', admin: true, password: null }, 2)
    return { env, app }
  }

  test.each([
    ['the admin who was made first', [], 'ana@example.com'],
    ['the admin with the address given', ['--email', ' Marko@Example.com '], 'marko@example.com'],
  ])('prints a working reset link for %s', async (_who, args, email) => {
    const { env, app } = await running()
    const { code, stdout, stderr } = await run(env, 'reset-admin-password', ...args)
    expect([code, stderr]).toEqual([0, ''])
    expect(stdout.match(/\n/g)).toHaveLength(1)
    const [, token] = /(?:^| )http:\/\/watchbill\.example\.com\/invitation\/([\w-]{43})\n$/.exec(stdout)!
    expect((await app.inject(`/api/v1/invitations/${token}`)).json()).toMatchObject({ kind: 'reset', email })
    expect((await post(app, `/api/v1/invitations/${token}`, { password: PASSWORD })).statusCode).toBe(200)
    expect((await post(app, '/api/v1/signin', { email, password: PASSWORD })).statusCode).toBe(200)
  })

  test('ends the link it printed before', async () => {
    const { env, app } = await running()
    const tokenOf = async () => /invitation\/([\w-]{43})/.exec((await run(env, 'reset-admin-password')).stdout)![1]!
    const first = await tokenOf()
    const second = await tokenOf()
    expect((await app.inject(`/api/v1/invitations/${first}`)).statusCode).toBe(410)
    expect((await app.inject(`/api/v1/invitations/${second}`)).statusCode).toBe(200)
  })

  test.each([
    ['nobody@example.com', 'There is no admin with the address nobody@example.com\n'],
    ['bo@example.com', 'There is no admin with the address bo@example.com\n'],
  ])('says that %s is no admin', async (email, said) => {
    const { env } = await running()
    expect(await run(env, 'reset-admin-password', '--email', email)).toEqual({ code: 1, stdout: '', stderr: said })
  })

  test('says what is wrong with the settings or the data', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'watchbill-'))
    dirs.push(dir)
    const env = { PUBLIC_URL: 'http://watchbill.example.com', DATA_DIR: dir }
    expect(await run({}, 'reset-admin-password')).toEqual({ code: 1, stdout: '', stderr: 'PUBLIC_URL is missing\n' })
    expect(await run(env, 'reset-admin-password'))
      .toEqual({ code: 1, stdout: '', stderr: `There is no database at ${join(dir, 'watchbill.db')}. Check DATA_DIR\n` })
    openDb(join(dir, 'watchbill.db')).close()
    expect(await run(env, 'reset-admin-password'))
      .toEqual({ code: 1, stdout: '', stderr: 'There is no admin yet. Open the pages and set the server up\n' })
  })

  test.each([[[]], [['help']], [['reset-admin-password', 'now']], [['reset-admin-password', '--name', 'x']],
    [['reset-admin-password', '--email']]])('%j prints how to use it and ends with 2', async (args) => {
    expect(await run({}, ...args)).toEqual({
      code: 2, stdout: '', stderr: 'Usage: node server/cli.ts reset-admin-password [--email <address>]\n',
    })
  })
})

describe('a reset and the API keys', () => {
  async function withKey() {
    const all = await team()
    const marko = signedIn(all.app, 'Marko')
    const make = async (cookie: string) =>
      (await send(all.app, cookie, 'POST', '/api/v1/keys', { name: 'workstation' })).json().key as string
    const [key, anas] = [await make(marko.cookie), await make(all.ana.cookie)]
    const opens = async (k: string) => (await post(all.app, '/api/v1/report', {
      v: 1, reporter: { id: '4c1a8f3e-92d7-4b05-bc6e-27a0f5d1983b', seq: 1, version: '0.1.0', scope: 'work' },
      projects: [], sessions: [], ended: [],
    }, { authorization: `Bearer ${k}` })).statusCode
    return { ...all, marko, key, anas, opens }
  }

  test('keeps them working unless asked', async () => {
    for (const body of [{ password: PASSWORD }, { password: PASSWORD, revokeKeys: false }]) {
      const { marko, key, reset, accept, opens } = await withKey()
      expect((await accept(await reset(marko.id), body)).statusCode).toBe(200)
      expect(await opens(key)).toBe(200)
    }
  })

  test('revokes all of this person\'s keys where asked', async () => {
    const { db, clock, marko, key, anas, reset, accept, opens } = await withKey()
    expect((await accept(await reset(marko.id), { password: PASSWORD, revokeKeys: true })).statusCode).toBe(200)
    expect(await opens(key)).toBe(401)
    expect(await opens(anas)).toBe(200)
    expect(db.prepare('SELECT revoked FROM api_key WHERE person = ?').get(marko.id)!.revoked).toBe(clock.now)
  })

  test('an invitation takes no such choice', async () => {
    const { app, invite, open, accept } = await team()
    const token = await invite()
    for (const revokeKeys of [true, false])
      expect(answer(await accept(token, { name: 'Marko', password: PASSWORD, revokeKeys })))
        .toEqual([400, { error: 'Only a reset link can revoke keys', field: 'revokeKeys' }])
    expect((await open(token)).statusCode).toBe(200)
    expect(count(app, 'person')).toBe(1)
  })
})
