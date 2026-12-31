// The server: what holds for every request, and the plugins with the routes.
import cookie from '@fastify/cookie'
import rateLimit from '@fastify/rate-limit'
import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import type { Config } from './config.ts'
import type { Db } from './db.ts'
import { HttpError } from './errors.ts'
import { createEvents, type Events } from './events.ts'
import { isIP } from 'node:net'
import type { StandIns } from './oidc.ts'
import { epicCheckRoutes } from './routes/epiccheck.ts'
import { keyRoutes } from './routes/keys.ts'
import { oidcRoutes } from './routes/oidc.ts'
import { peopleRoutes } from './routes/people.ts'
import { projectRoutes } from './routes/projects.ts'
import { reportRoutes } from './routes/report.ts'
import { wallRoutes } from './routes/wall.ts'
import { readSignIn, signinRoutes } from './signin.ts'
import { noteAlive, noteStart } from './wall.ts'

declare module 'fastify' {
  interface FastifyInstance {
    db: Db
    config: Config
    now: () => number
    startedAt: number // by the same clock
    events: Events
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

export type BuildOptions = {
  db: Db
  config: Config
  now?: () => number
  log?: (line: string) => void
  standIns?: StandIns // only for the tests: they stand in for Google and Microsoft, also over http
}

// Routes are added with app.register, so that the limits and hooks set here hold for them.
export function buildApp(o: BuildOptions): FastifyInstance {
  const { db, config, now = Date.now, log = console.log, standIns } = o
  const handle = answer(log)
  const app = Fastify({
    // One proxy: the peer is believed about the last address in X-Forwarded-For, the one it added,
    // and about none that the caller wrote before it. Fastify refuses a plain count of hops.
    trustProxy: config.TRUST_PROXY ? (_address: string, hop: number) => hop === 0 : false,
    // How long a whole request may take to arrive. Node looks only every 30 seconds, so a late one is
    // cut after 30 to 60.
    requestTimeout: 30_000,
    // An id in an address can be as long as the contract allows, or an admin could not get at it.
    routerOptions: { maxParamLength: 300 },
    // Fastify changes a body to make it fit unless told not to.
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
    // A broken address is refused before any hook runs.
    frameworkErrors: (error: FastifyError, req: FastifyRequest, reply: FastifyReply) =>
      handle(error, req, reply.header('content-security-policy', CSP)),
  })
  // The same for its headers, which Node gives 60 seconds unless told. The whole request gets no less.
  app.server.headersTimeout = 30_000
  app.decorate('db', db)
  app.decorate('config', config)
  app.decorate('now', now)
  const startedAt = now()
  noteStart(db)
  app.decorate('startedAt', startedAt)
  app.decorate('events', createEvents(db, now))
  // An event stream never ends by itself, and a stop waits for the requests that run.
  app.addHook('preClose', async () => app.events.close())
  app.addHook('onClose', async () => noteAlive(db, startedAt, now()))
  app.decorateRequest('person', null)
  app.decorateRequest('keyOwner', null)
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
  app.register(keyRoutes)
  app.register(reportRoutes)
  app.register(epicCheckRoutes)
  app.register(projectRoutes)
  app.register(wallRoutes)
  app.register(oidcRoutes, { log, standIns })
  return app
}
