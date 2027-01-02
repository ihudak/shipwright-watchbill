// The server: what holds for every request, and the plugins with the routes.
import cookie from '@fastify/cookie'
import rateLimit from '@fastify/rate-limit'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import type { Config } from './config.ts'
import type { Db } from './db.ts'
import { HttpError } from './errors.ts'
import { createEvents, type Events } from './events.ts'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { join, sep } from 'node:path'
import type { StandIns } from './oidc.ts'
import about from '../package.json' with { type: 'json' }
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
    startedAt: number // by the same clock. It moves when the clock is set back, so nobody keeps it
    events: Events
  }
}

const CSP = "default-src 'self'; img-src 'self' https: data:; frame-ancestors 'none'"
const NOT_VALID = 'The request is not valid'
const PAGES = join(import.meta.dirname, '..', 'dist') // where the build leaves them

// How a person calls a field, where its name in the request does not do.
const FIELDS: Record<string, string> = {
  code: 'setup code', email: 'e-mail address', gitName: 'Git name', team: 'choice of a team',
  greyDays: 'number of days', compactBelow: 'size below which Claude should not compact',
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

// Every error leaves as { error, field?, versions? }. What nobody expected goes to the log only.
function answer(log: (line: string) => void) {
  // Anything can be thrown, also null.
  return (thrown: FastifyError | HttpError | null | undefined, req: FastifyRequest, reply: FastifyReply) => {
    let error: HttpError
    if (thrown instanceof HttpError) error = thrown
    else if (thrown?.validation) error = refused(thrown)
    // Only Fastify's own errors are believed about their status. Another's may come from anywhere.
    else if (String(thrown?.code).startsWith('FST_') && thrown!.statusCode! >= 400 && thrown!.statusCode! < 500)
      error = new HttpError(thrown!.statusCode!, thrown!.statusCode === 413 ? 'The request is too large' : NOT_VALID)
    // The caller went away before the whole body was here. Nobody gets this answer.
    else if (thrown?.code === 'ECONNRESET' && !req.raw.complete) error = new HttpError(400, NOT_VALID)
    else {
      // The route's pattern and not the address asked for, which may hold a token.
      log(`Error in ${req.method} ${req.routeOptions.url ?? ''}: ${thrown?.stack ?? thrown}`)
      error = new HttpError(500, 'Something went wrong')
    }
    return reply.code(error.statusCode).send({ error: error.message, field: error.field, versions: error.versions })
  }
}

// The path of a request, or that of its route: a route also answers to its path written another way.
const underApi = (path = '') => /^\/api(?![^/?])/.test(path)

// What an open page goes by to see that the server was updated, so that it is older than its server. The
// index names the built files, and each of these has a hash of what it holds in its name.
function versionOf(dist: string): string {
  const index = join(dist, 'index.html')
  return createHash('sha256').update(about.version).update(existsSync(index) ? readFileSync(index) : '').digest('hex').slice(0, 12)
}

// Serves the built pages from this folder. The paths of the pages are known to the page itself, so
// index.html answers every path that is neither a file nor under /api.
function servePages(app: FastifyInstance, dist: string): void {
  const built = existsSync(join(dist, 'index.html'))
  if (built) app.register(fastifyStatic, {
    root: dist,
    cacheControl: false,
    // Files in assets have a hash in their name, and are kept for a year, but not with a sign-in cookie.
    setHeaders: (reply, path) => {
      if (path.startsWith(join(dist, 'assets') + sep) && reply.getHeader('cache-control') !== 'private, no-store')
        reply.header('cache-control', 'private, max-age=31536000, immutable')
    },
  })
  app.setNotFoundHandler((req, reply) => {
    // A missing file must not be answered with the page, which a browser would take for the file.
    if (underApi(req.url) || /^\/assets\//.test(req.url) || !['GET', 'HEAD'].includes(req.method))
      return reply.code(404).send({ error: 'Not found' })
    if (built) return reply.sendFile('index.html')
    return reply.code(503).type('text/plain; charset=utf-8')
      .send('The pages are not built. Run npm run build and start the server again.\n')
  })
}

export type BuildOptions = {
  db: Db
  config: Config
  now?: () => number
  log?: (line: string) => void
  standIns?: StandIns // only for the tests: they stand in for Google and Microsoft, also over http
  pages?: string // only for the tests: the folder with the built pages
}

// Routes are added with app.register, so that the limits and hooks set here hold for them.
export function buildApp(o: BuildOptions): FastifyInstance {
  const { db, config, now = Date.now, log = console.log, standIns, pages = PAGES } = o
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
      handle(error, req, reply.headers({ 'content-security-policy': CSP, 'cache-control': 'no-store' })),
  })
  // The same for its headers, which Node gives 60 seconds unless told. The whole request gets no less.
  app.server.headersTimeout = 30_000
  app.decorate('db', db)
  app.decorate('config', config)
  app.decorate('now', now)
  const startedAt = now()
  noteStart(db, startedAt)
  app.decorate('startedAt', startedAt)
  app.decorate('events', createEvents(db, now))
  // An event stream never ends by itself, and a stop waits for the requests that run.
  app.addHook('preClose', async () => app.events.close())
  app.addHook('onClose', async () => noteAlive(db, app.startedAt, now()))
  app.decorateRequest('person', null)
  app.decorateRequest('keyOwner', null)
  app.setErrorHandler(handle)

  const origin = config.PUBLIC_URL
  const version = versionOf(pages)
  app.addHook('onRequest', async (req, reply) => {
    reply.header('content-security-policy', CSP)
    if (underApi(req.url)) reply.header('x-watchbill-version', version)
    // Any answer can carry the sign-in cookie, so no cache that others share may store one. What has a
    // better rule sets it afterwards.
    reply.header('cache-control',
      underApi(req.url) || underApi(req.routeOptions.url) ? 'no-store' : 'private, no-cache')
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
  servePages(app, pages)
  return app
}
