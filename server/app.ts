// The server: what holds for every request, and the routes.
import cookie from '@fastify/cookie'
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import rateLimit from '@fastify/rate-limit'
import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import { Type } from 'typebox'
import type { Config } from './config.ts'
import { type Db, tx } from './db.ts'
import { HttpError } from './errors.ts'
import { isIP } from 'node:net'
import {
  acceptInvitation, createInvitation, createReset, emailFrom, greyDays, listPeople, openInvitations, openLink,
  PASSWORD, removeInvitation, removePerson, setAdmin, setGreyDays, setTeam, teamOn, textOrNull,
} from './people.ts'
import {
  adminOnly, createSignIn, FEW_TRIES, nameOrNull, readSignIn, setSignInCookie, signinRoutes,
} from './signin.ts'

declare module 'fastify' {
  interface FastifyInstance {
    db: Db
    config: Config
    now: () => number
  }
}

const CSP = "default-src 'self'; img-src 'self' https: data:; frame-ancestors 'none'"
const NOT_VALID = 'The request is not valid'

// How a person calls a field, where its name in the request does not do.
const FIELDS: Record<string, string> = {
  code: 'setup code', email: 'e-mail address', gitName: 'Git name', team: 'choice of a team',
  greyDays: 'number of days',
}

// What a route's schema refused, as a sentence about the field.
function refused({ validation = [] }: FastifyError): HttpError {
  const first = validation[0]
  const params = (first?.params ?? {}) as { limit?: number; missingProperty?: string; additionalProperty?: string }
  const unknown = params.additionalProperty
  if (unknown !== undefined) return new HttpError(400, `The field ${unknown} is not known`, unknown)
  const missing = params.missingProperty
  const field = missing ?? first?.instancePath.split('/')[1]
  if (!field) return new HttpError(400, NOT_VALID)
  const name = FIELDS[field] ?? field
  const { limit = 0 } = params
  if (missing !== undefined || (first?.keyword === 'minLength' && limit === 1))
    return new HttpError(400, `The ${name} is missing`, field)
  if (first?.keyword === 'minLength')
    return new HttpError(400, `The ${name} has to have at least ${limit} characters`, field)
  if (first?.keyword === 'maxLength')
    return new HttpError(400, `The ${name} can have at most ${limit} characters`, field)
  return new HttpError(400, `The ${name} is not valid`, field)
}

// Every error leaves as { error, field? }. What nobody expected goes to the log only.
function answer(log: (line: string) => void) {
  // Anything can be thrown, also null.
  return (thrown: FastifyError | HttpError | null | undefined, req: FastifyRequest, reply: FastifyReply) => {
    let error: HttpError
    if (thrown instanceof HttpError) error = thrown
    else if (thrown?.validation) error = refused(thrown)
    // Only Fastify's own errors are believed about their status. Another's may come from anywhere.
    else if (String(thrown?.code).startsWith('FST_') && thrown!.statusCode! >= 400 && thrown!.statusCode! < 500)
      error = new HttpError(thrown!.statusCode!, thrown!.statusCode === 413 ? 'The request is too large' : NOT_VALID)
    else {
      // The route's pattern and not the address asked for, which may hold a token.
      log(`Error in ${req.method} ${req.routeOptions.url ?? ''}: ${thrown?.stack ?? thrown}`)
      error = new HttpError(500, 'Something went wrong')
    }
    return reply.code(error.statusCode).send({ error: error.message, field: error.field })
  }
}

// The link that is passed on by hand: the server sends no mail.
export const linkFor = (config: Config, token: string): string => `${config.PUBLIC_URL}/invitation/${token}`

// People, invitations, resets, and the settings of the server.
const peopleRoutes: FastifyPluginAsyncTypebox = async (app) => {
  const { db, config, now } = app
  const admin = { onRequest: adminOnly }
  const settings = () => ({ team: teamOn(db), greyDays: greyDays(db) })

  app.get('/api/v1/people', admin, async () => ({ people: listPeople(db), invitations: openInvitations(db, now()) }))

  app.post('/api/v1/invitations', {
    ...admin,
    schema: {
      body: Type.Object({
        email: Type.String({ maxLength: 254 }),
        name: Type.Optional(nameOrNull),
      }, { additionalProperties: false }),
    },
  }, async (req) => {
    const to = { email: emailFrom(req.body.email), name: textOrNull(req.body.name ?? null) }
    return { link: linkFor(config, createInvitation(db, to, now())) }
  })

  app.delete<{ Params: { id: string } }>('/api/v1/invitations/:id', admin, async (req) => {
    removeInvitation(db, req.params.id)
    return { ok: true }
  })

  app.post<{ Params: { id: string } }>('/api/v1/people/:id/reset', admin, async req =>
    ({ link: linkFor(config, createReset(db, req.params.id, now())) }))

  app.patch('/api/v1/people/:id', {
    ...admin,
    schema: {
      params: Type.Object({ id: Type.String() }),
      body: Type.Object({ admin: Type.Boolean() }, { additionalProperties: false }),
    },
  }, async (req) => {
    setAdmin(db, req.params.id, req.body.admin)
    return { ok: true }
  })

  app.delete<{ Params: { id: string } }>('/api/v1/people/:id', admin, async (req) => {
    removePerson(db, req.params.id)
    return { ok: true }
  })

  app.get('/api/v1/settings', admin, async () => settings())

  app.put('/api/v1/settings', {
    ...admin,
    schema: {
      body: Type.Object({
        team: Type.Optional(Type.Boolean()),
        greyDays: Type.Optional(Type.Integer({ minimum: 1, maximum: 30 })),
      }, { additionalProperties: false }),
    },
  }, async (req) => {
    const { team, greyDays: days } = req.body
    tx(db, () => {
      if (team !== undefined) setTeam(db, team)
      if (days !== undefined) setGreyDays(db, days)
    })
    return settings()
  })

  // Opening a link changes nothing, so that what looks at links before a person does cannot use it up.
  app.get<{ Params: { token: string } }>('/api/v1/invitations/:token', async (req) => {
    const { kind, email, name } = openLink(db, req.params.token, now())
    return { kind, email, name: name ?? undefined }
  })

  app.post('/api/v1/invitations/:token', {
    config: FEW_TRIES,
    schema: {
      params: Type.Object({ token: Type.String() }),
      body: Type.Object({
        name: Type.Optional(nameOrNull),
        password: Type.String(PASSWORD),
      }, { additionalProperties: false }),
    },
  }, async (req, reply) => {
    const { name, password } = req.body
    const person = await acceptInvitation(db, req.params.token, { password }, name ?? undefined, now())
    setSignInCookie(reply, createSignIn(db, person.id, now()))
    return { ok: true }
  })
}

// Routes are added with app.register, so that the limits and hooks set here hold for them.
export function buildApp(o: { db: Db; config: Config; now?: () => number; log?: (line: string) => void }): FastifyInstance {
  const { db, config, now = Date.now, log = console.log } = o
  const handle = answer(log)
  const app = Fastify({
    // One proxy: the peer is believed about the last address in X-Forwarded-For, the one it added,
    // and about none that the caller wrote before it. Fastify refuses a plain count of hops.
    trustProxy: config.TRUST_PROXY ? (_address: string, hop: number) => hop === 0 : false,
    // Fastify changes a body to make it fit unless told not to.
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
    // A broken address is refused before any hook runs.
    frameworkErrors: (error: FastifyError, req: FastifyRequest, reply: FastifyReply) =>
      handle(error, req, reply.header('content-security-policy', CSP)),
  })
  app.decorate('db', db)
  app.decorate('config', config)
  app.decorate('now', now)
  app.decorateRequest('person', null)
  app.setErrorHandler(handle)
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'Not found' }))

  const origin = config.PUBLIC_URL
  app.addHook('onRequest', async (req, reply) => {
    reply.header('content-security-policy', CSP)
    // What a proxy forwards may be no address, such as one with its port. The peer's then counts:
    // a new port must not be a new caller.
    if (config.TRUST_PROXY && !isIP(req.ip)) delete req.headers['x-forwarded-for']
    // Only a browser sends these two headers, so a request without them is not another site's.
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return
    if ((req.headers.origin ?? origin) !== origin || req.headers['sec-fetch-site'] === 'cross-site')
      throw new HttpError(403, 'Another site may not do this')
  })

  app.register(cookie)
  app.after(() => { app.addHook('onRequest', readSignIn) }) // after the hook that reads cookies
  app.register(rateLimit, {
    global: false,
    errorResponseBuilder: () => new HttpError(429, 'Too many tries. Wait a minute and try again'),
  })
  app.register(signinRoutes, { log })
  app.register(peopleRoutes)
  return app
}
