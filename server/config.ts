// The settings, from environment variables. Every complaint about them is made here.
import { join } from 'node:path'

export type Config = {
  PUBLIC_URL: string      // where people open the pages, without a slash at the end
  PORT: number
  DATA_DIR: string
  TRUST_PROXY: boolean    // believe X-Forwarded-For
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  MICROSOFT_CLIENT_ID?: string
  MICROSOFT_CLIENT_SECRET?: string
  MICROSOFT_TENANT?: string
}

// consumers or a tenant's id. common and organizations are neither, and a domain name will not do:
// Microsoft names a tenant by its id in what it signs.
const TENANT = /^(consumers|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i

const SWITCH: Record<string, boolean> = { on: true, true: true, 1: true, off: false, false: false, 0: false }

function publicUrl(value: string): string {
  const url = URL.parse(value)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.href !== `${url.origin}/`)
    throw new Error('PUBLIC_URL has to be an http or https address without a path')
  return url.origin
}

export function readConfig(env: NodeJS.ProcessEnv): Config {
  const get = (name: string) => env[name]?.trim() || undefined // an empty variable counts as missing
  const need = (name: string) => {
    const value = get(name)
    if (!value) throw new Error(`${name} is missing`)
    return value
  }

  const config: Config = {
    PUBLIC_URL: publicUrl(need('PUBLIC_URL')),
    PORT: Number(get('PORT') ?? 8080),
    DATA_DIR: get('DATA_DIR') ?? '/data',
    TRUST_PROXY: false,
  }
  if (!Number.isInteger(config.PORT) || config.PORT < 1 || config.PORT > 65535)
    throw new Error('PORT has to be a number from 1 to 65535')
  const trust = SWITCH[get('TRUST_PROXY') ?? 'off']
  if (trust === undefined) throw new Error('TRUST_PROXY has to be on or off')
  config.TRUST_PROXY = trust

  if (get('GOOGLE_CLIENT_ID') || get('GOOGLE_CLIENT_SECRET')) {
    config.GOOGLE_CLIENT_ID = need('GOOGLE_CLIENT_ID')
    config.GOOGLE_CLIENT_SECRET = need('GOOGLE_CLIENT_SECRET')
  }
  if (get('MICROSOFT_CLIENT_ID') || get('MICROSOFT_CLIENT_SECRET')) {
    config.MICROSOFT_CLIENT_ID = need('MICROSOFT_CLIENT_ID')
    config.MICROSOFT_CLIENT_SECRET = need('MICROSOFT_CLIENT_SECRET')
    config.MICROSOFT_TENANT = need('MICROSOFT_TENANT')
    if (!TENANT.test(config.MICROSOFT_TENANT))
      throw new Error("MICROSOFT_TENANT: this version handles one tenant's id or consumers, not common, "
        + "organizations or a domain name; the tenant's id is in the Entra admin center, under Overview, Tenant ID")
  }
  return config
}

export const dbFile = (config: Config): string => join(config.DATA_DIR, 'watchbill.db')
