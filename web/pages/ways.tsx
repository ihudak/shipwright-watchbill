// The ways to sign in, and what the pages say of Google and Microsoft.
import { OIDC_ERRORS, type OidcError } from '../../server/oidc-errors.ts'

export type Provider = 'google' | 'microsoft'
export const PROVIDERS: [Provider, string][] = [['google', 'Google'], ['microsoft', 'Microsoft']]

// way: 'password', or who vouches for an account. An account is Google's, or else Microsoft's.
export const providerOf = (way: string): Provider | undefined =>
  way === 'password' ? undefined : way === 'https://accounts.google.com' ? 'google' : 'microsoft'

export const wayName = (way: string): string =>
  PROVIDERS.find(([provider]) => provider === providerOf(way))?.[1] ?? 'password'

// Why signing in with one of them did not work, as the address says where the server sent the browser
// back. Anybody can write an address, so only the known sentences are shown.
export function sentBack(): { code: string; sentence: string } | undefined {
  const code = new URLSearchParams(location.search).get('error')
  if (code === null) return
  return { code, sentence: OIDC_ERRORS[Object.hasOwn(OIDC_ERRORS, code) ? code as OidcError : 'failed'] }
}

const DOCS = 'https://github.com/ihudak/shipwright-watchbill/blob/main/docs'

export const HowTo = ({ provider, name }: { provider: Provider; name: string }) => (
  <a href={`${DOCS}/sign-in-${provider}.md`} target="_blank" rel="noreferrer">How to set up {name}</a>
)

type ProviderLinksProps = { start: Record<Provider, boolean>; verb: string; query?: string }

// Links and no buttons: the browser goes there itself. Only what is set up is offered.
export const ProviderLinks = ({ start, verb, query = '' }: ProviderLinksProps) => {
  const offered = PROVIDERS.filter(([provider]) => start[provider])
  return offered.length > 0 && (
    <div className="providers">
      {offered.map(([provider, name]) => (
        <a key={provider} className="button" href={`/api/v1/oidc/${provider}/start${query}`}>{verb} {name}</a>
      ))}
    </div>
  )
}
