// Signing in with Google and Microsoft. An account is known by its issuer and subject, never by its
// address: Microsoft says of the address "Never use it for authorization".
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import * as client from 'openid-client'
import type { Config } from './config.ts'
import { type Db, tx } from './db.ts'
import { HttpError } from './errors.ts'
import type { OidcError } from './oidc-errors.ts'
import { acceptInvitation, emailFrom, openLink, type Person, teamOn, textOrNull, updatePerson, waysOf } from './people.ts'
import { pictureFrom } from './signin.ts'

export { OIDC_ERRORS, type OidcError } from './oidc-errors.ts'

export const PROVIDERS = ['google', 'microsoft'] as const
export type Provider = typeof PROVIDERS[number]

const NAMES: Record<Provider, string> = { google: 'Google', microsoft: 'Microsoft' }

// Addresses that stand in for the providers. Only the tests give them, to buildApp.
export type StandIns = Partial<Record<Provider, string>>

// The tenant of personal Microsoft accounts. Its documents name it by this id only.
const CONSUMERS = '9188040d-6c67-4c5b-b112-36a304b66dad'

export function providerIssuer(provider: Provider, config: Pick<Config, 'MICROSOFT_TENANT'>): string {
  if (provider === 'google') return 'https://accounts.google.com'
  const tenant = config.MICROSOFT_TENANT!.toLowerCase()
  return `https://login.microsoftonline.com/${tenant === 'consumers' ? CONSUMERS : tenant}/v2.0`
}

// What one round to a provider keeps in the browser until it is back.
export type Flow = {
  provider: Provider
  verifier: string
  state: string
  nonce: string
  invitation?: string // the token of the invitation that is accepted
  person?: string     // whose profile the account is added to
  expires: number
}

export const FLOW_LASTS = 10 * 60_000

// A failure that the browser is sent back with.
export class OidcFailure extends Error {
  code: OidcError

  constructor(code: OidcError) {
    super(code)
    this.code = code
  }
}

export function createOidc(o: { config: Config; standIns?: StandIns; log: (line: string) => void }) {
  const { config, standIns = {}, log } = o
  const key = randomBytes(32) // a new one at each start, so a cookie of an earlier one counts no more
  const found = new Map<Provider, Promise<client.Configuration>>()

  const set = (provider: Provider) =>
    provider === 'google' ? !!config.GOOGLE_CLIENT_ID : !!config.MICROSOFT_CLIENT_ID
  // Microsoft's holds the tenant, so it is known only where Microsoft is set up.
  const issuerOf = (provider: Provider) => standIns[provider] ?? providerIssuer(provider, config)
  const redirectUri = (provider: Provider) => `${config.PUBLIC_URL}/api/v1/oidc/${provider}/callback`

  // The log gets the reason, which the browser does not.
  const logged = (provider: Provider, error: unknown, code: OidcError): OidcFailure => {
    // error: what the provider answered, such as invalid_client. cause: why it could not be asked.
    const { message, cause, error: answered } = error as Error & { error?: string }
    const reasons = [message, answered, cause instanceof Error ? cause.message : undefined]
    log(`Signing in with ${NAMES[provider]} failed: ${reasons.filter(Boolean).join(': ')}`)
    return new OidcFailure(code)
  }

  // Asked for on first use and kept, so that the server starts without a network.
  async function settings(provider: Provider): Promise<client.Configuration> {
    if (!set(provider)) throw new OidcFailure('off')
    let asked = found.get(provider)
    if (!asked) {
      const issuer = new URL(issuerOf(provider))
      // openid-client refuses plain http, which only a stand-in of the tests has.
      const http = standIns[provider] !== undefined && issuer.protocol === 'http:'
      asked = client.discovery(
        issuer,
        (provider === 'google' ? config.GOOGLE_CLIENT_ID : config.MICROSOFT_CLIENT_ID)!,
        (provider === 'google' ? config.GOOGLE_CLIENT_SECRET : config.MICROSOFT_CLIENT_SECRET)!,
        undefined,
        { execute: http ? [client.allowInsecureRequests] : [] },
      )
      found.set(provider, asked)
    }
    try {
      return await asked
    } catch (error) {
      if (found.get(provider) === asked) found.delete(provider) // the next try asks again
      throw logged(provider, error, 'unreachable')
    }
  }

  const mac = (content: string) => createHmac('sha256', key).update(content).digest()

  // The content of the cookie, signed, so that it cannot be changed unnoticed.
  const seal = (flow: Flow): string => {
    const content = Buffer.from(JSON.stringify(flow)).toString('base64url')
    return `${content}.${mac(content).toString('base64url')}`
  }

  function openFlow(value: string | undefined, provider: Provider, now: number): Flow | undefined {
    const [content = '', given = ''] = value?.split('.') ?? []
    const signature = Buffer.from(given, 'base64url')
    const right = mac(content)
    if (signature.length !== right.length || !timingSafeEqual(signature, right)) return
    const flow = JSON.parse(Buffer.from(content, 'base64url').toString()) as Flow
    return flow.provider === provider && flow.expires > now ? flow : undefined
  }

  // Where the browser goes, and the cookie it keeps meanwhile.
  async function begin(provider: Provider, intent: { invitation?: string; person?: string }, now: number) {
    const settingsOf = await settings(provider)
    const flow: Flow = {
      provider,
      verifier: client.randomPKCECodeVerifier(),
      state: client.randomState(),
      nonce: client.randomNonce(),
      ...intent,
      expires: now + FLOW_LASTS,
    }
    // PKCE, state and nonce always, also where a provider does not say that it knows PKCE.
    const url = client.buildAuthorizationUrl(settingsOf, {
      redirect_uri: redirectUri(provider),
      scope: 'openid email profile',
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: await client.calculatePKCECodeChallenge(flow.verifier),
      code_challenge_method: 'S256',
      prompt: 'select_account', // so that one who picked the wrong account can pick another
    })
    return { url: url.href, cookie: seal(flow) }
  }

  // What the provider says about the account that came back. query: of the callback, with its "?".
  async function claimsOf(flow: Flow, query: string) {
    const { provider, state, nonce, verifier } = flow
    const params = new URLSearchParams(query)
    if (params.get('state') !== state) throw new OidcFailure('state')
    const refused = params.get('error')
    if (refused === 'access_denied') throw new OidcFailure('cancelled')
    if (refused !== null) throw logged(provider, new Error(`the provider answered ${JSON.stringify(refused)}`), 'failed')
    const settingsOf = await settings(provider)
    try {
      // The address the provider was given, and not the one the request names.
      const tokens = await client.authorizationCodeGrant(settingsOf, new URL(redirectUri(provider) + query), {
        pkceCodeVerifier: verifier, expectedState: state, expectedNonce: nonce, idTokenExpected: true,
      })
      return tokens.claims()!
    } catch (error) {
      throw logged(provider, error, 'failed')
    }
  }

  return { set, issuerOf, begin, openFlow, claimsOf }
}

type Claims = client.IDToken

// The person who added this account, if somebody did.
export function personOfAccount(db: Db, claims: Claims): string | undefined {
  return db.prepare('SELECT person FROM identity WHERE issuer = ? AND subject = ?').get(claims.iss, claims.sub)
    ?.person as string | undefined
}

// Whether this is written as an address is.
function isAddress(value: string): boolean {
  try {
    return !!emailFrom(value)
  } catch (error) {
    if (error instanceof HttpError) return false
    throw error
  }
}

// The address to compare the invitation's with. It is not stored, and nobody is found by it.
function confirmedAddress(provider: Provider, claims: Claims): string {
  let { email } = claims
  const { email_verified: verified, preferred_username: username } = claims
  // Microsoft's work accounts often have no email. Their user name is mostly an address.
  if (provider === 'microsoft' && email === undefined && typeof username === 'string' && isAddress(username))
    email = username
  // Google always says whether it has confirmed the address. Microsoft does not say: there the secret
  // link of the invitation is the proof, and comparing the address only guards against picking the
  // wrong account.
  const confirmed = provider === 'google' ? verified === true : verified !== false
  if (typeof email !== 'string' || !confirmed) throw new OidcFailure(`${provider}_unconfirmed`)
  return email
}

// Why acceptInvitation refused, told apart by the status and by what is in the database. Nothing for a
// status that is not foreseen here.
function refusal(db: Db, claims: Claims, status: number): OidcError | undefined {
  if (status === 410) return 'gone'
  if (status === 403) return 'email'
  if (status !== 409) return
  if (!teamOn(db)) return 'one_person'
  return personOfAccount(db, claims) ? 'taken' : 'known'
}

// A picture only from https. Where the account has another or none, the person has none.
function pictureOf(claims: Claims): string | undefined {
  try {
    return typeof claims.picture === 'string' ? pictureFrom(claims.picture) : undefined
  } catch (error) {
    if (error instanceof HttpError) return
    throw error
  }
}

// Makes the person of the invitation and ties the account to them.
export async function joinWithAccount(
  db: Db, provider: Provider, token: string, claims: Claims, now: number,
): Promise<Person> {
  try {
    const link = openLink(db, token, now)
    if (link.kind === 'reset') throw new OidcFailure('reset')
    const email = confirmedAddress(provider, claims)
    // The provider's name only where the admin gave none.
    const name = link.name ? undefined : textOrNull(typeof claims.name === 'string' ? claims.name.slice(0, 200) : null)
    if (name === null) throw new OidcFailure('name')
    const person = await acceptInvitation(db, token, { issuer: claims.iss, subject: claims.sub, email }, name, now)
    updatePerson(db, person.id, { picture: pictureOf(claims) })
    return person
  } catch (error) {
    const code = error instanceof HttpError ? refusal(db, claims, error.statusCode) : undefined
    throw code ? new OidcFailure(code) : error // as it is, it is written to the log
  }
}

// Ties the account to a person who is signed in. Doing it again changes nothing. A person has one
// account of a provider, since the ways to sign in name each provider once.
export function tieAccount(db: Db, person: string, claims: Claims): void {
  tx(db, () => {
    const owner = personOfAccount(db, claims)
    if (owner === person) return
    if (owner) throw new OidcFailure('taken')
    if (db.prepare('SELECT 1 FROM identity WHERE person = ? AND issuer = ?').get(person, claims.iss))
      throw new OidcFailure('second')
    db.prepare('INSERT INTO identity (issuer, subject, person) VALUES (?, ?, ?)').run(claims.iss, claims.sub, person)
  })
}

// Removes the person's accounts of one provider, unless nothing would be left to sign in with. Their
// other sign-ins end: keep is the hash of the present one.
export function untieAccount(
  db: Db, oidc: ReturnType<typeof createOidc>, person: Person, provider: Provider, keep: string,
): void {
  // Every account is Google's or Microsoft's, also that of a Microsoft tenant that was set before.
  const ofProvider = (issuer: string) => (issuer === oidc.issuerOf('google')) === (provider === 'google')
  // An account is a way to sign in only while its provider is set up.
  const usable = PROVIDERS.filter(oidc.set).map(oidc.issuerOf)

  tx(db, () => {
    const ways = waysOf(db, person.id)
    const gone = ways.filter(way => way !== 'password' && ofProvider(way))
    if (!gone.length) throw new HttpError(404, `You have not added an account of ${NAMES[provider]}`)
    if (!ways.some(way => !gone.includes(way) && (way === 'password' || usable.includes(way))))
      throw new HttpError(409, 'This is your only way to sign in')
    for (const issuer of gone) db.prepare('DELETE FROM identity WHERE person = ? AND issuer = ?').run(person.id, issuer)
    db.prepare('DELETE FROM signin WHERE person = ? AND token <> ?').run(person.id, keep)
  })
}
