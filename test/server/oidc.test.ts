import { once } from 'node:events'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import Provider, { interactionPolicy } from 'oidc-provider'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  acceptInvitation, createInvitation, createReset, insertPerson, listPeople, setTeam,
} from '../../server/people.ts'
import { OIDC_ERRORS, providerIssuer } from '../../server/oidc.ts'
import { createSignIn } from '../../server/signin.ts'
import { signedIn, startApp } from '../helpers.ts'

const PUBLIC = 'http://watchbill.example.com'
const NAMES = ['google', 'microsoft'] as const
type Name = typeof NAMES[number]

// What oidc-provider stores, in memory. Given so that it does not warn about its own.
const stored = new Map<string, Record<string, unknown>>()
class Store {
  kind: string
  constructor(kind: string) { this.kind = kind }
  key(id: string) { return `${this.kind}:${id}` }
  async upsert(id: string, payload: object) { stored.set(this.key(id), { ...payload }) }
  async find(id: string) { return stored.get(this.key(id)) }
  async findByUid(uid: string) {
    return [...stored].find(([key, value]) => key.startsWith(`${this.kind}:`) && value.uid === uid)?.[1]
  }
  async findByUserCode() { return undefined }
  async consume(id: string) { stored.get(this.key(id))!.consumed = true }
  async destroy(id: string) { stored.delete(this.key(id)) }
  async revokeByGrantId(grant: string) {
    for (const [key, value] of stored) if (value.grantId === grant) stored.delete(key)
  }
}

// An oidc-provider on a free port of localhost. It signs in whoever the test says, asking nothing.
type StandIn = {
  issuer: string
  claims: Record<string, unknown> // of the account that is signed in there
  down: boolean                   // answers 503 to everything
  server: Server
}

async function standIn(name: Name): Promise<StandIn> {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const it: StandIn = { issuer, claims: { sub: 'nobody' }, down: false, server }
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  // Google and Microsoft know the prompt that lets a person pick an account; here it has to be added.
  const policy = interactionPolicy.base()
  policy.add(new interactionPolicy.Prompt({ name: 'select_account', requestable: true }))
  const provider = new Provider(issuer, {
    // Each stand-in keeps its own.
    adapter: class extends Store { constructor(kind: string) { super(`${name} ${kind}`) } },
    clients: [{
      client_id: `${name}-id`, client_secret: `${name}-secret`, token_endpoint_auth_method: 'client_secret_post',
      redirect_uris: [`${PUBLIC}/api/v1/oidc/${name}/callback`],
    }],
    claims: { openid: ['sub'], email: ['email', 'email_verified'], profile: ['name', 'picture', 'preferred_username'] },
    conformIdTokenClaims: false, // Google and Microsoft put these claims into the id token
    findAccount: (_ctx, sub) => ({ accountId: sub, claims: async () => ({ ...it.claims, sub }) }),
    jwks: { keys: [privateKey.export({ format: 'jwk' })] },
    cookies: { keys: [randomBytes(32).toString('hex')] },
    pkce: { required: () => true },
    features: { devInteractions: { enabled: false } },
    interactions: { policy, url: (_ctx, interaction) => `/interaction/${interaction.uid}` },
    ttl: { AccessToken: 60, Grant: 60, IdToken: 60, Interaction: 60, Session: 60 },
    async loadExistingGrant(ctx) {
      const grant = new ctx.oidc.provider.Grant({
        clientId: ctx.oidc.client!.clientId, accountId: ctx.oidc.session!.accountId,
      })
      grant.addOIDCScope('openid email profile')
      await grant.save()
      return grant
    },
  })
  const handle = provider.callback()
  server.on('request', (req, res) => {
    if (it.down) return void res.writeHead(503).end()
    if (req.url!.startsWith('/interaction/'))
      return void provider.interactionFinished(req, res, {
        login: { accountId: String(it.claims.sub) }, select_account: {},
      })
    void handle(req, res)
  })
  return it
}

let google: StandIn
let microsoft: StandIn
beforeAll(async () => { [google, microsoft] = await Promise.all(NAMES.map(standIn)) as [StandIn, StandIn] })
afterAll(async () => {
  for (const { server } of [google, microsoft]) {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
})
beforeEach(() => {
  google.claims = { sub: 'g-marko', email: 'Marko@Example.com', email_verified: true, name: 'Marko' }
  microsoft.claims = { sub: 'm-marko', email: 'marko@example.com', name: 'Marko M' }
  google.down = microsoft.down = false
})

const ENV = {
  GOOGLE_CLIENT_ID: 'google-id', GOOGLE_CLIENT_SECRET: 'google-secret',
  MICROSOFT_CLIENT_ID: 'microsoft-id', MICROSOFT_CLIENT_SECRET: 'microsoft-secret', MICROSOFT_TENANT: 'consumers',
}

async function team(env: Record<string, string> = ENV) {
  const clock = { now: 1_000_000 }
  const started = await startApp({
    env, now: () => clock.now, standIns: { google: google.issuer, microsoft: microsoft.issuer },
  })
  const { app, db } = started
  setTeam(db, true)
  const ana = signedIn(app, { name: 'Ana', admin: true })
  const invite = (email = 'marko@example.com', name: string | null = null) =>
    createInvitation(db, { email, name }, ana.id, clock.now)
  const count = (table: string) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n
  const me = async (cookie: string) => (await app.inject({ url: '/api/v1/me', headers: { cookie } })).json()
  return { ...started, clock, ana, invite, count, me }
}
type App = Awaited<ReturnType<typeof team>>['app']

type Res = Awaited<ReturnType<App['inject']>>
const setCookies = (res: Res) => res.cookies as { name: string; value: string; [key: string]: unknown }[]
const signInCookie = (res: Res) => {
  const found = setCookies(res).find(c => c.name === 'watchbill')
  return found && `watchbill=${found.value}`
}
const location = (res: Res) => {
  expect(res.statusCode, res.body).toBe(302)
  return res.headers.location as string
}

// The first half: the app sends the browser to the provider.
async function start(app: App, name: Name, query = '', cookie = '', headers: Record<string, string> = {}) {
  const res = await app.inject({ url: `/api/v1/oidc/${name}/start${query}`, headers: { cookie, ...headers } })
  const flow = setCookies(res).find(c => c.name === 'watchbill_oidc')!
  return { res, to: location(res), flow, cookie: flow && `${flow.name}=${flow.value}` }
}

// The browser at the provider: follows its redirects until one leads back. Returns that path.
async function atProvider(to: string): Promise<string> {
  const jar = new Map<string, string>()
  let url = new URL(to)
  for (let hop = 0; hop < 10; hop++) {
    const res = await fetch(url, {
      redirect: 'manual', headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') },
    })
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';')
      const at = pair!.indexOf('=')
      jar.set(pair!.slice(0, at), pair!.slice(at + 1))
    }
    const next = res.headers.get('location')
    if (!next) throw new Error(`The provider answered ${res.status}: ${await res.text()}`)
    url = new URL(next, url)
    if (url.origin === PUBLIC) return url.pathname + url.search
  }
  throw new Error('The provider redirects without end')
}

const callback = (app: App, path: string, cookie: string) => app.inject({ url: path, headers: { cookie } })

// The whole round. `cookie` is what the browser holds for the app before it starts.
async function round(app: App, name: Name, query = '', cookie = '') {
  const started = await start(app, name, query, cookie)
  const back = await atProvider(started.to)
  const res = await callback(app, back, [cookie, started.cookie].filter(Boolean).join('; '))
  return { res, to: location(res), signIn: signInCookie(res) }
}

describe('the way to the provider', () => {
  test('carries state, nonce and PKCE, and keeps them in a short cookie', async () => {
    const { app } = await team()
    for (const [name, standing] of [['google', google], ['microsoft', microsoft]] as const) {
      const { to, flow } = await start(app, name)
      const url = new URL(to)
      expect(url.origin).toBe(standing.issuer)
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        client_id: `${name}-id`, redirect_uri: `${PUBLIC}/api/v1/oidc/${name}/callback`,
        response_type: 'code', scope: 'openid email profile', code_challenge_method: 'S256',
        prompt: 'select_account',
        state: expect.stringMatching(/.{20}/), nonce: expect.stringMatching(/.{20}/),
        code_challenge: expect.stringMatching(/.{43}/),
      })
      expect(flow).toMatchObject({ httpOnly: true, sameSite: 'Lax', maxAge: 600, path: `/api/v1/oidc/${name}` })
      expect(flow.secure).toBeUndefined()
    }
  })

  test('the address to come back to is not taken from the request', async () => {
    const { app } = await team()
    const { to } = await start(app, 'google', '', '', { host: 'evil.example.org', 'x-forwarded-host': 'evil.example.org' })
    expect(new URL(to).searchParams.get('redirect_uri')).toBe(`${PUBLIC}/api/v1/oidc/google/callback`)
  })

  test('the cookie is Secure where the pages are https', async () => {
    const { app } = await team({ ...ENV, PUBLIC_URL: 'https://watchbill.example.com' })
    expect((await start(app, 'google')).flow.secure).toBe(true)
  })

  test('a provider that is not set up, or not known', async () => {
    const { app } = await team({})
    expect((await start(app, 'google')).to).toBe('/signin?error=off')
    expect(location(await callback(app, '/api/v1/oidc/google/callback', ''))).toBe('/signin?error=off')
    expect((await app.inject('/api/v1/oidc/github/start')).statusCode).toBe(404)
  })

  test('a provider that cannot be reached is asked again the next time', async () => {
    const { app, lines } = await team()
    google.down = true
    expect((await start(app, 'google')).to).toBe('/signin?error=unreachable')
    expect(lines.join('\n')).toContain('Google')
    google.down = false
    expect(new URL((await start(app, 'google')).to).origin).toBe(google.issuer)
  })

  test('the settings of a provider are asked for once and kept', async () => {
    const { app } = await team()
    await start(app, 'google')
    google.down = true
    expect(new URL((await start(app, 'google')).to).origin).toBe(google.issuer)
  })

  test('without a stand-in, the providers are the real ones', () => {
    const config = { MICROSOFT_TENANT: 'consumers' }
    expect(providerIssuer('google', config)).toBe('https://accounts.google.com')
    expect(providerIssuer('microsoft', config))
      .toBe('https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0')
    expect(providerIssuer('microsoft', { MICROSOFT_TENANT: '0F8FAD5B-D9CB-469F-A165-70867728950E' }))
      .toBe('https://login.microsoftonline.com/0f8fad5b-d9cb-469f-a165-70867728950e/v2.0')
  })
})

describe('accepting an invitation with an account', () => {
  test.each(NAMES)('%s: makes the person, ties the account and signs them in', async (name) => {
    const { app, db, invite, me } = await team()
    const token = invite()
    const { to, signIn, res } = await round(app, name, `?invitation=${token}`)
    expect(to).toBe('/')
    expect(await me(signIn!)).toMatchObject({
      email: 'marko@example.com', name: name === 'google' ? 'Marko' : 'Marko M', admin: false,
      ways: [name === 'google' ? google.issuer : microsoft.issuer],
    })
    expect(db.prepare('SELECT subject FROM identity').get()!.subject).toBe(name === 'google' ? 'g-marko' : 'm-marko')
    // The cookie of the round is gone.
    expect(setCookies(res).find(c => c.name === 'watchbill_oidc')).toMatchObject({ value: '', path: `/api/v1/oidc/${name}` })
  })

  test('tells the admins, whose page of people changes', async () => {
    const { app, ana, invite } = await team()
    const told: string[][] = []
    app.events.tell = people => { told.push([...people]) }
    await round(app, 'google', `?invitation=${invite()}`)
    expect(told).toEqual([[ana.id]])
  })

  test('the name the admin gave stays, and an https picture is taken', async () => {
    const { app, invite, me } = await team()
    google.claims = { ...google.claims, picture: 'https://example.com/marko.png' }
    const { signIn } = await round(app, 'google', `?invitation=${invite('marko@example.com', 'Marko K')}`)
    expect(await me(signIn!)).toMatchObject({ name: 'Marko K', picture: 'https://example.com/marko.png', gitName: null })
  })

  test('a picture that is not https is left out', async () => {
    const { app, invite, me } = await team()
    google.claims = { ...google.claims, picture: 'http://example.com/marko.png' }
    const { signIn } = await round(app, 'google', `?invitation=${invite()}`)
    expect(await me(signIn!)).toMatchObject({ name: 'Marko', picture: null })
  })

  test('without a name from anywhere, nothing is made', async () => {
    const { app, invite, count } = await team()
    delete google.claims.name
    const token = invite()
    expect((await round(app, 'google', `?invitation=${token}`)).to).toBe(`/invitation/${token}?error=name`)
    expect([count('person'), count('identity')]).toEqual([1, 0])
  })

  test('another address is refused, and nothing is tied', async () => {
    const { app, invite, count } = await team()
    const token = invite('bo@example.com')
    const { to, signIn } = await round(app, 'google', `?invitation=${token}`)
    expect(to).toBe(`/invitation/${token}?error=email`)
    expect(signIn).toBeUndefined()
    expect([count('person'), count('identity'), count('signin')]).toEqual([1, 0, 1])
  })

  test.each([
    ['google', { email_verified: false }],
    ['google', { email_verified: undefined }], // Google always sends it, so it has to be there
    ['google', { email: undefined }],
    ['microsoft', { email_verified: false }],
    ['microsoft', { email: undefined }], // and no preferred_username either
    ['microsoft', { email: undefined, preferred_username: 'marko' }], // which is no address
    ['google', { email: undefined, preferred_username: 'marko@example.com' }],
  ] as const)('%s with %o gave no confirmed address', async (name, claims) => {
    const { app, invite, count } = await team()
    const standing = name === 'google' ? google : microsoft
    standing.claims = { ...standing.claims, ...claims }
    const token = invite()
    expect((await round(app, name, `?invitation=${token}`)).to).toBe(`/invitation/${token}?error=${name}_unconfirmed`)
    expect([count('person'), count('identity')]).toEqual([1, 0])
  })

  test('a Microsoft account without an address is compared by its user name', async () => {
    const { app, db, invite, me } = await team()
    microsoft.claims = { sub: 'm-marko', name: 'Marko', preferred_username: 'Marko@Example.com' }
    const { to, signIn } = await round(app, 'microsoft', `?invitation=${invite()}`)
    expect(to).toBe('/')
    expect(await me(signIn!)).toMatchObject({ email: 'marko@example.com', ways: [microsoft.issuer] })
    expect(db.prepare('SELECT subject FROM identity').get()!.subject).toBe('m-marko')
  })

  test('a Microsoft user name that is another address is refused', async () => {
    const { app, invite, count } = await team()
    microsoft.claims = { sub: 'm-marko', name: 'Marko', preferred_username: 'bo@example.com' }
    const token = invite()
    expect((await round(app, 'microsoft', `?invitation=${token}`)).to).toBe(`/invitation/${token}?error=email`)
    expect([count('person'), count('identity')]).toEqual([1, 0])
  })

  test('the user name does not count where Microsoft gives an address', async () => {
    const { app, invite } = await team()
    microsoft.claims = { sub: 'm-marko', name: 'Marko', email: 'bo@example.com', preferred_username: 'marko@example.com' }
    const token = invite()
    expect((await round(app, 'microsoft', `?invitation=${token}`)).to).toBe(`/invitation/${token}?error=email`)
  })

  test('a link that does not work, one for a password, and a server for one person', async () => {
    const { app, db, ana, clock, invite, count } = await team()
    expect((await round(app, 'google', '?invitation=unknown')).to).toBe('/invitation/unknown?error=gone')
    const reset = createReset(db, ana.id, ana.id, clock.now)
    expect((await round(app, 'google', `?invitation=${reset}`)).to).toBe(`/invitation/${reset}?error=reset`)
    const token = invite()
    setTeam(db, false)
    expect((await round(app, 'google', `?invitation=${token}`)).to).toBe(`/invitation/${token}?error=one_person`)
    expect([count('person'), count('identity')]).toEqual([1, 0])
  })

  test('something that is no token leads nowhere else', async () => {
    const { app } = await team()
    for (const bad of ['', '..', '%2F%2Fevil.example.org', 'a'.repeat(101), 'a&invitation=b'])
      expect((await start(app, 'google', `?invitation=${bad}`)).to, bad).toBe('/signin?error=gone')
  })

  test('a refusal nobody foresaw is written to the log', async () => {
    const { app, lines, invite, count } = await team()
    const token = invite('marko@example.com', '\u0001') // a name the routes would not have let in
    expect((await round(app, 'google', `?invitation=${token}`)).to).toBe(`/invitation/${token}?error=failed`)
    expect(lines.join('\n')).toContain('The name is missing')
    expect(lines.join('\n')).not.toContain(token)
    expect(count('person')).toBe(1)
  })

  test('an account or an address that is somebody’s here', async () => {
    const { app, db, clock, ana, invite, count } = await team()
    db.prepare('INSERT INTO identity (issuer, subject, person) VALUES (?, ?, ?)').run(google.issuer, 'g-marko', ana.id)
    const token = invite()
    expect((await round(app, 'google', `?invitation=${token}`)).to).toBe(`/invitation/${token}?error=taken`)
    insertPerson(db, { email: 'marko@example.com', name: 'Marko', admin: false, password: null }, clock.now)
    expect((await round(app, 'microsoft', `?invitation=${token}`)).to).toBe(`/invitation/${token}?error=known`)
    expect([count('person'), count('identity')]).toEqual([2, 1])
  })
})

describe('signing in with a tied account', () => {
  test('works, also after its address changed', async () => {
    const { app, invite, me, count } = await team()
    const first = await round(app, 'google', `?invitation=${invite()}`)
    google.claims = { sub: 'g-marko', email: 'other@example.com', email_verified: false }
    const { to, signIn } = await round(app, 'google')
    expect(to).toBe('/')
    expect((await me(signIn!)).id).toBe((await me(first.signIn!)).id)
    expect(count('person')).toBe(2)
  })

  test('an account that nobody tied is refused, also with the address of a person', async () => {
    const { app, count } = await team()
    google.claims = { sub: 'g-stranger', email: 'ana@example.com', email_verified: true }
    const { to, signIn } = await round(app, 'google')
    expect(to).toBe('/signin?error=unknown')
    expect(signIn).toBeUndefined()
    expect([count('identity'), count('signin')]).toEqual([0, 1])
  })

  test('a new password removes the added accounts', async () => {
    const { app, db, ana, clock, me } = await team()
    await round(app, 'google', '?tie=1', ana.cookie)
    const reset = createReset(db, ana.id, ana.id, clock.now)
    await acceptInvitation(db, reset, { password: 'correct horse battery' }, undefined, clock.now)
    expect((await round(app, 'google')).to).toBe('/signin?error=unknown')
    const cookie = `watchbill=${createSignIn(db, ana.id, clock.now)}`
    expect((await me(cookie)).ways).toEqual(['password'])
  })

  test('the same subject at the other provider is another account', async () => {
    const { app, invite } = await team()
    await round(app, 'google', `?invitation=${invite()}`)
    microsoft.claims = { sub: 'g-marko' }
    expect((await round(app, 'microsoft')).to).toBe('/signin?error=unknown')
  })
})

describe('the way back', () => {
  const tied = async () => {
    const t = await team()
    t.db.prepare('INSERT INTO identity (issuer, subject, person) VALUES (?, ?, ?)').run(google.issuer, 'g-marko', t.ana.id)
    const refused = async (path: string, cookie: string) => {
      const res = await callback(t.app, path, cookie)
      expect(signInCookie(res)).toBeUndefined()
      expect(setCookies(res).find(c => c.name === 'watchbill_oidc'))
        .toMatchObject({ value: '', path: '/api/v1/oidc/google', expires: new Date(0) })
      return location(res)
    }
    return { ...t, refused }
  }
  const change = (path: string, key: string, value?: string) => {
    const url = new URL(path, PUBLIC)
    if (value === undefined) url.searchParams.delete(key)
    else url.searchParams.set(key, value)
    return url.pathname + url.search
  }

  test('a wrong or missing state is refused', async () => {
    const { app, refused, count } = await tied()
    const { to, cookie } = await start(app, 'google')
    const back = await atProvider(to)
    expect(await refused(change(back, 'state', 'wrong'), cookie)).toBe('/signin?error=state')
    expect(await refused(change(back, 'state'), cookie)).toBe('/signin?error=state')
    expect(count('signin')).toBe(1)
  })

  test('the cookie is needed, unchanged, of this provider and not too old', async () => {
    const { app, clock, refused } = await tied()
    const { to, cookie } = await start(app, 'google')
    const back = await atProvider(to)
    expect(await refused(back, '')).toBe('/signin?error=state')

    const [name, value] = cookie.split('=') as [string, string]
    const [content, mac] = value.split('.') as [string, string]
    const forged = Buffer.from(JSON.stringify({
      ...JSON.parse(Buffer.from(content, 'base64url').toString()), person: 'somebody',
    })).toString('base64url')
    for (const bad of [`${forged}.${mac}`, content, `${content}.`, 'x.y'])
      expect(await refused(back, `${name}=${bad}`), bad).toBe('/signin?error=state')

    const other = await start(app, 'microsoft')
    expect(await refused(back, other.cookie)).toBe('/signin?error=state')

    // A cookie of another start of the server.
    const second = await tied()
    expect(await second.refused(back, cookie)).toBe('/signin?error=state')

    clock.now += 10 * 60_000
    expect(await refused(back, cookie)).toBe('/signin?error=state')
  })

  test('a cancelled and a failed sign-in', async () => {
    const { app, refused, lines } = await tied()
    const { to, cookie } = await start(app, 'google')
    const state = new URL(to).searchParams.get('state')!
    const back = `/api/v1/oidc/google/callback?state=${state}`
    expect(await refused(`${back}&error=access_denied`, cookie)).toBe('/signin?error=cancelled')
    expect(await refused(`${back}&error=server_error`, cookie)).toBe('/signin?error=failed')
    expect(await refused(`${back}&code=invented&iss=${google.issuer}`, cookie)).toBe('/signin?error=failed')
    expect(lines.join('\n')).toContain('Google')
    expect(lines.join('\n')).not.toContain('google-secret')
  })

  test('a wrong client secret is named in the log, and not shown', async () => {
    const { app, lines } = await team({ ...ENV, GOOGLE_CLIENT_SECRET: 'mistyped-secret' })
    expect((await round(app, 'google')).to).toBe('/signin?error=failed')
    expect(lines.join('\n')).toContain('invalid_client')
    expect(lines.join('\n')).not.toContain('mistyped-secret')
  })

  test('a code works once', async () => {
    const { app, refused } = await tied()
    const { to, cookie } = await start(app, 'google')
    const back = await atProvider(to)
    expect(location(await callback(app, back, cookie))).toBe('/')
    expect(await refused(back, cookie)).toBe('/signin?error=failed')
  })

  test('HEAD does not use up a code', async () => {
    const { app } = await tied()
    const { to, cookie } = await start(app, 'google')
    const back = await atProvider(to)
    expect((await app.inject({ method: 'HEAD', url: back, headers: { cookie } })).statusCode).toBe(404)
    expect(location(await callback(app, back, cookie))).toBe('/')
  })
})

describe('adding an account in the profile', () => {
  test('a signed-in person ties an account and can sign in with it', async () => {
    const { app, ana, me, count } = await team()
    google.claims = { sub: 'g-ana', email: 'someone.else@example.com', email_verified: false }
    const { to } = await round(app, 'google', '?tie=1', ana.cookie)
    expect(to).toBe('/profile')
    expect((await me(ana.cookie)).ways).toEqual([google.issuer])
    expect((await round(app, 'google', '?tie=1', ana.cookie)).to).toBe('/profile') // again changes nothing
    expect(count('identity')).toBe(1)
    const { signIn } = await round(app, 'google')
    expect((await me(signIn!)).id).toBe(ana.id)
  })

  test('an account of somebody else is not taken over', async () => {
    const { app, ana, me } = await team()
    const marko = signedIn(app, 'Marko')
    await round(app, 'google', '?tie=1', marko.cookie)
    expect((await round(app, 'google', '?tie=1', ana.cookie)).to).toBe('/profile?error=taken')
    expect((await me(ana.cookie)).ways).toEqual([])
  })

  test('a second account of a provider is refused until the first is removed', async () => {
    const { app, db, ana, me, count } = await team()
    db.prepare("UPDATE person SET password = 'x' WHERE id = ?").run(ana.id)
    await round(app, 'google', '?tie=1', ana.cookie)
    google.claims = { sub: 'g-second' }
    expect((await round(app, 'google', '?tie=1', ana.cookie)).to).toBe('/profile?error=second')
    expect((await round(app, 'google')).to).toBe('/signin?error=unknown')
    expect(count('identity')).toBe(1)
    expect((await round(app, 'microsoft', '?tie=1', ana.cookie)).to).toBe('/profile') // another provider

    const res = await app.inject({
      method: 'DELETE', url: '/api/v1/me/identities/google', headers: { cookie: ana.cookie },
    })
    expect(res.statusCode).toBe(200)
    expect((await round(app, 'google', '?tie=1', ana.cookie)).to).toBe('/profile')
    expect((await me(ana.cookie)).ways).toContain(google.issuer)
    expect((await round(app, 'google')).to).toBe('/')
  })

  test('needs the same person signed in at the start and at the end', async () => {
    const { app, ana, count } = await team()
    expect((await start(app, 'google', '?tie=1')).to).toBe('/signin?error=signin')

    const marko = signedIn(app, 'Marko')
    for (const later of ['', marko.cookie]) {
      const started = await start(app, 'google', '?tie=1', ana.cookie)
      const back = await atProvider(started.to)
      const res = await callback(app, back, [later, started.cookie].join('; '))
      expect(location(res)).toBe('/profile?error=signin')
    }
    expect(count('identity')).toBe(0)
  })

  test('another site cannot start it', async () => {
    const { app, ana } = await team()
    for (const site of ['cross-site', 'same-site'])
      expect((await start(app, 'google', '?tie=1', ana.cookie, { 'sec-fetch-site': site })).to)
        .toBe('/profile?error=cross_site')
    expect((await start(app, 'google', '?tie=1', ana.cookie, { 'sec-fetch-site': 'same-origin' })).to)
      .toContain(google.issuer)
  })
})

describe('removing an account', () => {
  const remove = (app: App, provider: string, cookie: string, headers: Record<string, string> = {}) =>
    app.inject({ method: 'DELETE', url: `/api/v1/me/identities/${provider}`, headers: { cookie, ...headers } })
  const answer = (res: Res) => [res.statusCode, res.json()]
  const LAST = [409, { error: 'This is your only way to sign in' }]

  test('removes the one of that provider, but never the last way to sign in', async () => {
    const { app, db, ana, me } = await team()
    await round(app, 'google', '?tie=1', ana.cookie)
    await round(app, 'microsoft', '?tie=1', ana.cookie)
    expect(answer(await remove(app, 'google', ana.cookie))).toEqual([200, { ok: true }])
    expect((await me(ana.cookie)).ways).toEqual([microsoft.issuer])
    expect(answer(await remove(app, 'microsoft', ana.cookie))).toEqual(LAST)
    expect((await me(ana.cookie)).ways).toEqual([microsoft.issuer])

    db.prepare("UPDATE person SET password = 'x' WHERE id = ?").run(ana.id)
    expect((await me(ana.cookie)).ways).toEqual(['password', microsoft.issuer])
    expect(answer(await remove(app, 'microsoft', ana.cookie))).toEqual([200, { ok: true }])
    expect((await me(ana.cookie)).ways).toEqual(['password'])
  })

  test('ends the other sign-ins of the person, and no more', async () => {
    const { app, db, ana, clock } = await team()
    const other = `watchbill=${createSignIn(db, ana.id, clock.now)}`
    const marko = signedIn(app, 'Marko')
    await round(app, 'google', '?tie=1', ana.cookie)
    await round(app, 'microsoft', '?tie=1', ana.cookie)
    const status = async (cookie: string) =>
      (await app.inject({ url: '/api/v1/me', headers: { cookie } })).statusCode

    // What is refused ends nothing.
    expect((await remove(app, 'google', marko.cookie)).statusCode).toBe(404)
    expect(await status(other)).toBe(200)

    expect((await remove(app, 'google', ana.cookie)).statusCode).toBe(200)
    expect([await status(ana.cookie), await status(other), await status(marko.cookie)]).toEqual([200, 401, 200])
  })

  test('an account of a provider that is not set up any more is no way to sign in', async () => {
    const env = { GOOGLE_CLIENT_ID: 'google-id', GOOGLE_CLIENT_SECRET: 'google-secret' }
    const { app, db, ana } = await team(env)
    const add = db.prepare('INSERT INTO identity (issuer, subject, person) VALUES (?, ?, ?)')
    add.run(google.issuer, 'g-ana', ana.id)
    // Microsoft is not set up, so this is one of a tenant that was.
    add.run('https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0', 'm-ana', ana.id)
    expect(answer(await remove(app, 'google', ana.cookie))).toEqual(LAST)
    expect(answer(await remove(app, 'microsoft', ana.cookie))).toEqual([200, { ok: true }])
  })

  test('needs a person, an account that is there, and this site', async () => {
    const { app, ana } = await team()
    expect((await remove(app, 'google', '')).statusCode).toBe(401)
    expect(answer(await remove(app, 'google', ana.cookie)))
      .toEqual([404, { error: 'You have not added an account of Google' }])
    expect((await remove(app, 'github', ana.cookie)).statusCode).toBe(404)
    expect((await remove(app, 'google', ana.cookie, { origin: 'https://evil.example.org' })).statusCode).toBe(403)
  })
})

describe('too many tries', () => {
  const SLOW = 'slow-down'

  test('30 starts a minute, then back to the page the person came from', async () => {
    const { app, ana } = await team()
    for (let i = 0; i < 30; i++) expect(new URL((await start(app, 'google')).to).origin).toBe(google.issuer)
    expect((await start(app, 'google')).to).toBe(`/signin?error=${SLOW}`)
    expect((await start(app, 'microsoft')).to).toBe(`/signin?error=${SLOW}`)
    expect((await start(app, 'google', '?invitation=abc')).to).toBe(`/invitation/abc?error=${SLOW}`)
    expect((await start(app, 'google', '?tie=1', ana.cookie)).to).toBe(`/profile?error=${SLOW}`)
    // Another caller is not held up.
    const res = await app.inject({ url: '/api/v1/oidc/google/start', remoteAddress: '192.0.2.7' })
    expect(new URL(res.headers.location as string).origin).toBe(google.issuer)
  })

  test('30 callbacks a minute, and the cookie goes also then', async () => {
    const { app, ana } = await team()
    const { cookie } = await start(app, 'google', '?tie=1', ana.cookie)
    const url = '/api/v1/oidc/google/callback'
    for (let i = 0; i < 30; i++) expect(location(await callback(app, url, ''))).toBe('/signin?error=state')
    const res = await callback(app, url, cookie)
    expect(location(res)).toBe(`/profile?error=${SLOW}`)
    expect(setCookies(res).find(c => c.name === 'watchbill_oidc')).toMatchObject({ value: '' })
    expect(OIDC_ERRORS[SLOW]).toBe('Too many tries. Wait a minute and try again')
  })
})

test('the list of people prepares each statement once, however many they are', async () => {
  const { db } = await team()
  const prepare = vi.spyOn(db, 'prepare')
  listPeople(db)
  const forOne = prepare.mock.calls.length
  for (const name of ['bo', 'cy'])
    insertPerson(db, { email: `${name}@example.com`, name, admin: false, password: null }, 0)
  prepare.mockClear()
  expect(listPeople(db)).toHaveLength(3)
  expect(prepare.mock.calls.length).toBe(forOne)
})

test('every code has a sentence', () => {
  for (const sentence of Object.values(OIDC_ERRORS)) expect(sentence).toMatch(/^[A-Z]/)
  expect(OIDC_ERRORS.google_unconfirmed).toBe('Google gave no confirmed address')
  expect(OIDC_ERRORS.microsoft_unconfirmed).toBe('Microsoft gave no confirmed address')
})
