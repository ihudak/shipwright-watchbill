// Random tokens, their hashes, and passwords.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

export const newToken = (prefix: string): string => prefix + randomBytes(32).toString('base64url')

// A token is long and random, so one fast hash is enough. The database holds only this.
export const hashToken = (t: string): string => createHash('sha256').update(t).digest('hex')

// scrypt with N = 2^17 needs 128 MiB, more than Node allows unless told.
const COST = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, COST, (error, key) => error ? reject(error) : resolve(key))
  })
}

// Stored as 'scrypt$salt$key', 16 and 32 bytes in base64url.
const STORED = /^scrypt\$([\w-]{22})\$([\w-]{43})$/

export async function hashPassword(p: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await derive(p, salt)
  return `scrypt$${salt.toString('base64url')}$${key.toString('base64url')}`
}

export async function checkPassword(p: string, stored: string): Promise<boolean> {
  const [, salt, key] = STORED.exec(stored) ?? []
  if (!salt || !key) return false
  return timingSafeEqual(await derive(p, Buffer.from(salt, 'base64url')), Buffer.from(key, 'base64url'))
}
