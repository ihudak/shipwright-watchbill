import { expect, test } from 'vitest'
import { checkPassword, hashPassword, hashToken, newToken } from '../../server/secrets.ts'

test('a token is the prefix and 32 random bytes', () => {
  expect(newToken('wbk_')).toMatch(/^wbk_[\w-]{43}$/)
  expect(newToken('wbk_')).not.toBe(newToken('wbk_'))
})

test('a token is stored as its SHA-256', () => {
  expect(hashToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

test('a password checks true and another false', async () => {
  const stored = await hashPassword('correct horse battery')
  expect(stored).not.toContain('correct horse')
  expect(await checkPassword('correct horse battery', stored)).toBe(true)
  expect(await checkPassword('correct horse batterY', stored)).toBe(false)
})

test('the same password is stored differently each time', async () => {
  expect(await hashPassword('correct horse battery')).not.toBe(await hashPassword('correct horse battery'))
})

test('a damaged stored value checks false without a throw', async () => {
  const stored = await hashPassword('correct horse battery')
  for (const damaged of ['', 'nonsense', 'scrypt$$', stored.slice(0, -1), `${stored}x`, stored.replace('scrypt', 'plain')]) {
    expect(await checkPassword('correct horse battery', damaged), damaged).toBe(false)
  }
})
