// Who is asking: the sign-in cookie, setup, signing in with a password, and one's own profile.
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { randomInt } from 'node:crypto'
import { Type } from 'typebox'
import { VERSIONS } from '../contract/report.ts'
import { hearingOfPerson } from './access.ts'
import { DAY, type Db, tx } from './db.ts'
import { HttpError } from './errors.ts'
import {
  emailFrom, hasAdmin, insertPerson, LISTS, nameFrom, PASSWORD, passwordOf, type Person, personById, setTeam, teamOn,
  textOrNull, updatePerson, VIEWS, waysOf,
} from './people.ts'
import { checkPassword, hashPassword, hashToken, newToken } from './secrets.ts'

declare module 'fastify' {
  interface FastifyRequest {
    person: Person | null // who is signed in
  }
}

const COOKIE = 'watchbill'
const LASTS = 30 * DAY

export function requirePerson(req: FastifyRequest): Person {
  if (!req.person) throw new HttpError(401, 'Sign in first')
  return req.person
}

export function requireAdmin(req: FastifyRequest): Person {
  const person = requirePerson(req)
  if (!person.admin) throw new HttpError(403, 'Only an admin may do this')
  return person
}

// The sign-in of the request's cookie, if it is one and not too old, and whose it is.
function signInOf(req: FastifyRequest) {
  const token = req.cookies[COOKIE]
  if (!token) return
  const { db, now } = req.server
  const hash = hashToken(token)
  const row = db.prepare('SELECT person, expires FROM signin WHERE token = ? AND expires > ?').get(hash, now())
  if (!row) return
  return { token, hash, person: personById(db, row.person as string), expires: row.expires as number }
}

// The hash of the sign-in the request came with, as the database holds it. For a signed-in person.
export const presentSignIn = (req: FastifyRequest): string => signInOf(req)!.hash

// The options of a route, to be used as they are or spread into its own. Who asks is looked at before
// the body, so that 401 and 403 come first, and again right before the handler: a body can take a
// while to arrive, and the sign-in or the role may end meanwhile.
export function only(check: (req: FastifyRequest) => Person) {
  return {
    onRequest: async (req: FastifyRequest): Promise<void> => { check(req) },
    preHandler: async (req: FastifyRequest): Promise<void> => {
      req.person = signInOf(req)?.person ?? null
      check(req)
    },
  }
}

export const personOnly = only(requirePerson)
export const adminOnly = only(requireAdmin)

// For a clock that was set back: no sign-in lasts longer than one that begins now.
export function shortenSignIns(db: Db, now: number): void {
  db.prepare('UPDATE signin SET expires = ?1 WHERE expires > ?1').run(now + LASTS)
}

// Returns the token for the cookie. The database holds only its hash.
export function createSignIn(db: Db, person: string, now: number): string {
  const token = newToken('')
  db.prepare('DELETE FROM signin WHERE expires <= ?').run(now)
  db.prepare('INSERT INTO signin (token, person, expires) VALUES (?, ?, ?)').run(hashToken(token), person, now + LASTS)
  return token
}

export function setSignInCookie(reply: FastifyReply, token: string): void {
  const { PUBLIC_URL } = reply.server.config
  reply.header('cache-control', 'private, no-store')
  reply.setCookie(COOKIE, token, {
    path: '/', httpOnly: true, sameSite: 'lax', secure: PUBLIC_URL.startsWith('https:'), maxAge: LASTS / 1000,
  })
}

// Sets req.person from the cookie. A sign-in in use is renewed, at most once a day. What a page asks by itself
// while nobody looks at it is no use: a tab that somebody forgot would keep them signed in for ever. Nor is a
// load of the page and its files, since such a tab also loads itself anew: what the page then asks is.
export async function readSignIn(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const found = signInOf(req)
  if (!found) return
  const { db, now } = req.server
  const { token, hash, person, expires } = found
  req.person = person
  if (!req.url.startsWith('/api/') || req.headers['x-watchbill-unseen'] !== undefined) return
  const at = now()
  if (expires > at + LASTS - DAY) return
  db.prepare('UPDATE signin SET expires = ? WHERE token = ?').run(at + LASTS, hash)
  setSignInCookie(reply, token)
}

// No 0 and O, 1, I and L, B and 8, S and 5, Z and 2.
const CODE_CHARACTERS = 'ACDEFGHJKMNPQRTUVWXY34679'
const newCode = () => Array.from({ length: 8 }, () => CODE_CHARACTERS[randomInt(CODE_CHARACTERS.length)]).join('')
const bare = (code: string) => code.toUpperCase().replace(/[\s-]/g, '')

// What a password is checked against where there is none, so that the answer takes as long.
const NO_PASSWORD = `scrypt$${'A'.repeat(22)}$${'A'.repeat(43)}`

const ALREADY_SET_UP = 'This server is set up already. Sign in'

// Few tries, so that neither a password, the setup code nor a link can be guessed.
export const FEW_TRIES = { rateLimit: { max: 10, timeWindow: 60_000 } }

const WRONG = 'The e-mail address or the password is wrong'

// null is let through where a name is needed, so that it is answered as a missing one.
export const nameOrNull = Type.Union([Type.String({ maxLength: 200 }), Type.Null()])

// The address as it is stored, which can be longer than what was typed.
export function pictureFrom(input: string): string {
  const href = input.startsWith('https://') ? URL.parse(input)?.href : undefined
  if (!href) throw new HttpError(400, 'The picture has to be an https address', 'picture')
  if (href.length > 2000) throw new HttpError(400, 'The picture can have at most 2000 characters', 'picture')
  return href
}

export const signinRoutes: FastifyPluginAsyncTypebox<{ log: (line: string) => void }> = async (app, { log }) => {
  const { db, config, now } = app

  // A new code at each start, for as long as there is no admin.
  const code = newCode()
  if (!hasAdmin(db)) log(`Setup code: ${code.slice(0, 4)}-${code.slice(4)}`)

  const me = (person: Person) => ({ ...person, team: teamOn(db), ways: waysOf(db, person.id) })

  // versions: of the contract, for the reporters.
  app.get('/api/v1/start', async () => ({
    setup: !hasAdmin(db), google: !!config.GOOGLE_CLIENT_ID, microsoft: !!config.MICROSOFT_CLIENT_ID,
    versions: VERSIONS,
  }))

  app.post('/api/v1/setup', {
    config: FEW_TRIES,
    schema: {
      body: Type.Object({
        code: Type.String({ maxLength: 20 }),
        name: nameOrNull,
        email: Type.String({ maxLength: 254 }),
        password: Type.String(PASSWORD),
        team: Type.Boolean(),
      }, { additionalProperties: false }),
    },
  }, async (req, reply) => {
    if (hasAdmin(db)) throw new HttpError(409, ALREADY_SET_UP)
    if (bare(req.body.code) !== code)
      throw new HttpError(403, 'This is not the setup code in the log of the server', 'code')
    const email = emailFrom(req.body.email)
    const name = nameFrom(req.body.name)
    const password = await hashPassword(req.body.password)
    const id = tx(db, () => {
      // Looked at again: another setup may have run while the password was hashed.
      if (hasAdmin(db)) throw new HttpError(409, ALREADY_SET_UP)
      setTeam(db, req.body.team)
      return insertPerson(db, { email, name, admin: true, password }, now())
    })
    setSignInCookie(reply, createSignIn(db, id, now()))
    return { ok: true }
  })

  app.post('/api/v1/signin', {
    config: FEW_TRIES,
    schema: {
      body: Type.Object({
        email: Type.String({ maxLength: 254 }),
        password: Type.String({ maxLength: PASSWORD.maxLength }),
      }, { additionalProperties: false }),
    },
  }, async (req, reply) => {
    const found = passwordOf(db, req.body.email)
    const right = await checkPassword(req.body.password, found?.password ?? NO_PASSWORD)
    if (!found || !right) throw new HttpError(401, WRONG)
    const token = tx(db, () => {
      // Looked at again: checking took a while, and the password may have been reset meanwhile.
      const still = passwordOf(db, req.body.email)
      if (still?.id !== found.id || still.password !== found.password) throw new HttpError(401, WRONG)
      return createSignIn(db, found.id, now())
    })
    setSignInCookie(reply, token)
    return { ok: true }
  })

  app.post('/api/v1/signout', async (req, reply) => {
    const token = req.cookies[COOKIE]
    if (token) db.prepare('DELETE FROM signin WHERE token = ?').run(hashToken(token))
    reply.clearCookie(COOKIE, { path: '/' })
    return { ok: true }
  })

  app.get('/api/v1/me', async req => me(requirePerson(req)))

  app.put('/api/v1/me', {
    ...personOnly,
    schema: {
      body: Type.Object({
        name: Type.Optional(nameOrNull),
        picture: Type.Optional(Type.Union([Type.String(), Type.Null()])),
        gitName: Type.Optional(nameOrNull),
        view: Type.Optional(Type.Enum(VIEWS)),
        list: Type.Optional(Type.Enum(LISTS)),
        compactBelow: Type.Optional(Type.Union([Type.Integer({ minimum: 100_000, maximum: 100_000_000 }), Type.Null()])),
      }, { additionalProperties: false }),
    },
  }, async (req) => {
    const { id } = requirePerson(req)
    const { name, picture, gitName, view, list, compactBelow } = req.body
    const changes = {
      name: name === undefined ? undefined : nameFrom(name),
      picture: typeof picture === 'string' ? pictureFrom(picture) : picture,
      gitName: gitName === undefined ? undefined : textOrNull(gitName),
      view,
      list,
      compactBelow,
    }
    // Others see the name and the picture, and nothing else of this.
    const shown = changes.name !== undefined || changes.picture !== undefined
    const heard = shown ? hearingOfPerson(db, id) : undefined
    updatePerson(db, id, changes)
    if (heard) app.events.tell(heard())
    return me(personById(db, id)!)
  })
}
