// Signing in with Google and Microsoft. A browser opens the two GET routes itself, so they answer
// with a redirect, also when something does not work.
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { adminsOf } from '../access.ts'
import { HttpError } from '../errors.ts'
import {
  createOidc, type Flow, FLOW_LASTS, joinWithAccount, OidcFailure, personOfAccount, type Provider, PROVIDERS,
  type StandIns, tieAccount, untieAccount,
} from '../oidc.ts'
import { createSignIn, personOnly, presentSignIn, readSignIn, requirePerson, setSignInCookie } from '../signin.ts'

const COOKIE = 'watchbill_oidc'

// For each caller, as the limit of the sign-in counts them.
const TRIES = { rateLimit: { max: 30, timeWindow: 60_000 } }

const isToken = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,100}$/.test(value)

type Params = { Params: { provider: string } }
type Start = Params & { Querystring: { invitation?: unknown; tie?: unknown } }
type Intent = Pick<Flow, 'invitation' | 'person'>

export const oidcRoutes: FastifyPluginAsync<{ standIns?: StandIns; log: (line: string) => void }> = async (app, o) => {
  const { db, config, now } = app
  const oidc = createOidc({ config, ...o })

  const providerOf = (req: FastifyRequest<Params>): Provider => {
    const provider = PROVIDERS.find(p => p === req.params.provider)
    if (!provider) throw new HttpError(404, 'Not found')
    return provider
  }

  const cookieFor = (provider: Provider) => ({
    path: `/api/v1/oidc/${provider}`, httpOnly: true, sameSite: 'lax' as const,
    secure: config.PUBLIC_URL.startsWith('https:'),
  })

  // Sends the browser to the page the person came from, with why it did not work.
  function back(req: FastifyRequest, reply: FastifyReply, intent: Intent, thrown: unknown) {
    let code = 'failed'
    if (thrown instanceof OidcFailure) code = thrown.code
    else o.log(`Error in GET ${req.routeOptions.url}: ${(thrown as Error)?.stack ?? thrown}`)
    const page = intent.person ? '/profile'
      : intent.invitation ? `/invitation/${encodeURIComponent(intent.invitation)}` : '/signin'
    return reply.redirect(`${page}?error=${code}`)
  }

  // What the person set out to do, as the start is asked.
  function intentOf({ query: { invitation, tie }, person }: FastifyRequest<Start>): Intent {
    if (tie !== undefined) return { person: person?.id }
    return isToken(invitation) ? { invitation } : {}
  }

  // What both routes share. Too many tries are answered with a redirect too.
  const opened = <R extends Params>(intent: (req: FastifyRequest<R>, reply: FastifyReply) => Intent) => ({
    config: TRIES,
    exposeHeadRoute: false, // HEAD would run the handler, and a code works once
    errorHandler: (error: unknown, req: FastifyRequest, reply: FastifyReply) => {
      if (!(error instanceof HttpError) || error.statusCode !== 429) throw error // for the server's handler
      return back(req, reply, intent(req as FastifyRequest<R>, reply), new OidcFailure('slow-down'))
    },
  })

  // The flow of the callback's cookie, which is deleted whatever comes of the request.
  function takeFlow(req: FastifyRequest<Params>, reply: FastifyReply): Flow | undefined {
    const provider = providerOf(req)
    reply.clearCookie(COOKIE, cookieFor(provider))
    return oidc.openFlow(req.cookies[COOKIE], provider, now())
  }

  app.get<Start>('/api/v1/oidc/:provider/start', opened<Start>(intentOf), async (req, reply) => {
    const provider = providerOf(req)
    const { invitation, tie } = req.query
    const intent: Intent = {}
    try {
      if (tie !== undefined) {
        if (!req.person) throw new OidcFailure('signin')
        intent.person = req.person.id
        // Only a browser sends this header. Another site, also a neighbour, may not start this.
        const site = req.headers['sec-fetch-site']
        if (site === 'cross-site' || site === 'same-site') throw new OidcFailure('cross_site')
      } else if (invitation !== undefined) {
        if (!isToken(invitation)) throw new OidcFailure('gone')
        intent.invitation = invitation
      }
      const { url, cookie } = await oidc.begin(provider, intent, now())
      reply.setCookie(COOKIE, cookie, { ...cookieFor(provider), maxAge: FLOW_LASTS / 1000 })
      return reply.redirect(url)
    } catch (error) {
      return back(req, reply, intent, error)
    }
  })

  const tooMany = (req: FastifyRequest<Params>, reply: FastifyReply): Intent => takeFlow(req, reply) ?? {}

  app.get<Params>('/api/v1/oidc/:provider/callback', opened<Params>(tooMany), async (req, reply) => {
    const provider = providerOf(req)
    const flow = takeFlow(req, reply)
    let intent: Intent = {}
    try {
      if (!oidc.set(provider)) throw new OidcFailure('off')
      if (!flow) throw new OidcFailure('state')
      intent = flow
      const claims = await oidc.claimsOf(flow, new URL(req.url, config.PUBLIC_URL).search)

      if (flow.person) {
        // Looked at again: asking the provider took a while, and the sign-in may have ended.
        req.person = null
        await readSignIn(req, reply)
        if ((req.person as FastifyRequest['person'])?.id !== flow.person) throw new OidcFailure('signin')
        tieAccount(db, flow.person, claims)
        return reply.redirect('/profile')
      }

      let person: string
      if (flow.invitation !== undefined) {
        person = (await joinWithAccount(db, provider, flow.invitation, claims, now())).id
        app.events.tell(adminsOf(db)) // their page of people changes
      } else {
        const owner = personOfAccount(db, claims)
        if (!owner) throw new OidcFailure('unknown')
        person = owner
      }
      setSignInCookie(reply, createSignIn(db, person, now()))
      return reply.redirect('/')
    } catch (error) {
      return back(req, reply, intent, error)
    }
  })

  app.delete<Params>('/api/v1/me/identities/:provider', personOnly, async (req) => {
    untieAccount(db, oidc, requirePerson(req), providerOf(req), presentSignIn(req))
    return { ok: true }
  })
}
