// The API keys of the reporters: making, listing and revoking them, and who a call with one is from.
import { normalizeIP } from '@fastify/rate-limit'
import type { FastifyRequest } from 'fastify'
import { randomUUID } from 'node:crypto'
import { type Db, tx } from './db.ts'
import { HttpError } from './errors.ts'
import { hashToken, newToken } from './secrets.ts'

declare module 'fastify' {
  interface FastifyRequest {
    keyOwner: string | null // the person whose API key the call came with
  }
}

const MOST_KEYS = 50 // that are not revoked
const MINUTE = 60_000

// The key is returned this once. The database holds only its hash.
export function createKey(db: Db, person: string, name: string, now: number): { id: string; key: string } {
  const id = randomUUID()
  const key = newToken('wbk_')
  tx(db, () => {
    const { n } = db.prepare('SELECT count(*) AS n FROM api_key WHERE person = ? AND revoked IS NULL').get(person)!
    if (Number(n) >= MOST_KEYS) throw new HttpError(409, `You have ${MOST_KEYS} keys. Revoke one first`)
    db.prepare('INSERT INTO api_key (id, person, name, hash, created) VALUES (?, ?, ?, ?, ?)')
      .run(id, person, name, hashToken(key), now)
  })
  return { id, key }
}

const time = (value: unknown) => value === null ? null : new Date(value as number).toISOString()

// The revoked ones too.
export function listKeys(db: Db, person: string) {
  return db.prepare('SELECT id, name, created, last_used, revoked FROM api_key WHERE person = ? ORDER BY created, rowid')
    .all(person).map(key => ({
      id: key.id as string,
      name: key.name as string,
      created: time(key.created),
      lastUsed: time(key.last_used),
      revoked: time(key.revoked),
    }))
}

// A key that is revoked already keeps its date. Another person's is answered like one that is not there.
export function revokeKey(db: Db, person: string, id: string, now: number): void {
  const { changes } = db.prepare('UPDATE api_key SET revoked = coalesce(revoked, ?) WHERE id = ? AND person = ?')
    .run(now, id, person)
  if (!changes) throw new HttpError(404, 'This key is not there')
}

// The key in an Authorization header.
const keyIn = (header: string | undefined) => /^Bearer +(wbk_[\w-]+)$/i.exec(header ?? '')?.[1]

// The person whose key this is, or null. Notes that the key was used, at most once a minute.
export function personOfKey(db: Db, bearer: string | undefined, now: number): string | null {
  const key = keyIn(bearer)
  if (!key) return null
  const found = db.prepare('SELECT id, person, last_used FROM api_key WHERE hash = ? AND revoked IS NULL')
    .get(hashToken(key))
  if (!found) return null
  if (found.last_used === null || now - (found.last_used as number) >= MINUTE)
    db.prepare('UPDATE api_key SET last_used = ? WHERE id = ?').run(now, found.id!)
  return found.person as string
}

function lookAtKey(req: FastifyRequest): void {
  const { db, now } = req.server
  req.keyOwner = personOfKey(db, req.headers.authorization, now())
}

function refuseWithoutKey(req: FastifyRequest): void {
  if (!req.keyOwner) throw new HttpError(401, 'The API key is missing or not valid')
}

// The options of a route for a reporter, to be spread into its own: req.keyOwner is the person.
// most: how many calls a minute one key may make of this route.
// The hooks run in this order: the key is looked up, the limit counts the call, a call without a
// key is refused. All of it before the body is read. The key is looked at again right before the
// handler: a body can take a while to arrive, and the key may be revoked meanwhile.
// A route with a config of its own has to keep this config in it, or it has no limit.
export const requireKey = (most: number) => ({
  config: {
    rateLimit: {
      // By key. Calls without a right one count by address, with as few tries as at the sign-in.
      max: (req: FastifyRequest) => req.keyOwner ? most : 10,
      keyGenerator: (req: FastifyRequest) => req.keyOwner
        ? `key ${hashToken(keyIn(req.headers.authorization)!)}`
        : `address ${normalizeIP(req.ip)}`,
      timeWindow: MINUTE,
    },
  },
  onRequest: async (req: FastifyRequest): Promise<void> => { lookAtKey(req) },
  preParsing: async (req: FastifyRequest): Promise<void> => { refuseWithoutKey(req) },
  preHandler: async (req: FastifyRequest): Promise<void> => {
    lookAtKey(req)
    refuseWithoutKey(req)
  },
})
