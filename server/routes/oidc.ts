// Signing in with Google and Microsoft. A browser opens the two GET routes itself, so they answer
// with a redirect, also when something does not work.
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { HttpError } from '../errors.ts'
import {
  createOidc, type Flow, FLOW_LASTS, joinWithAccount, OidcFailure, personOfAccount, type Provider, PROVIDERS,
  type StandIns, tieAccount, untieAccount,
} from '../oidc.ts'
import { createSignIn, personOnly, readSignIn, requirePerson, setSignInCookie } from '../signin.ts'

const COOKIE = 'watchbill_oidc'

type Params = { Params: { provider: string } }
type Query = { invitation?: unknown; tie?: unknown }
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

  // No HEAD: it would run the handler, and a code works once.
  app.get<Params & { Querystring: Query }>('/api/v1/oidc/:provider/start', { exposeHeadRoute: false }, async (req, reply) => {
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
        if (typeof invitation !== 'string' || !/^[\w-]{1,100}$/.test(invitation)) throw new OidcFailure('gone')
        intent.invitation = invitation
      }
      const { url, cookie } = await oidc.begin(provider, intent, now())
      reply.setCookie(COOKIE, cookie, { ...cookieFor(provider), maxAge: FLOW_LASTS / 1000 })
      return reply.redirect(url)
    } catch (error) {
      return back(req, reply, intent, error)
    }
  })

  app.get<Params>('/api/v1/oidc/:provider/callback', { exposeHeadRoute: false }, async (req, reply) => {
    const provider = providerOf(req)
    const flow = oidc.openFlow(req.cookies[COOKIE], provider, now())
    reply.clearCookie(COOKIE, cookieFor(provider)) // whatever comes of it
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
      if (flow.invitation !== undefined) person = (await joinWithAccount(db, provider, flow.invitation, claims, now())).id
      else {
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
    untieAccount(db, oidc, requirePerson(req), providerOf(req))
    return { ok: true }
  })
}
