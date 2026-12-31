import { describe, expect, test } from 'vitest'
import { dbFile, readConfig } from '../../server/config.ts'

const url = { PUBLIC_URL: 'https://watch.example.com' }
const google = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' }
const microsoft = { MICROSOFT_CLIENT_ID: 'id', MICROSOFT_CLIENT_SECRET: 'secret', MICROSOFT_TENANT: 'consumers' }

describe('readConfig', () => {
  test('the defaults', () => {
    expect(readConfig(url)).toEqual({ PUBLIC_URL: 'https://watch.example.com', PORT: 8080, DATA_DIR: '/data', TRUST_PROXY: false })
  })

  test('what is set is taken', () => {
    const env = { ...url, ...google, ...microsoft, PORT: '3000', DATA_DIR: '/tmp/x', TRUST_PROXY: 'on' }
    expect(readConfig(env)).toEqual({ ...env, PORT: 3000, TRUST_PROXY: true })
    expect(dbFile(readConfig(env))).toBe('/tmp/x/watchbill.db')
  })

  test('PUBLIC_URL is required, and empty counts as missing', () => {
    expect(() => readConfig({})).toThrow('PUBLIC_URL is missing')
    expect(() => readConfig({ PUBLIC_URL: '' })).toThrow('PUBLIC_URL is missing')
  })

  test('PUBLIC_URL is an http or https address without a path', () => {
    expect(readConfig({ PUBLIC_URL: 'http://192.168.0.5:8080/' }).PUBLIC_URL).toBe('http://192.168.0.5:8080')
    for (const bad of ['watch.example.com', 'ftp://watch.example.com', 'https://watch.example.com/wb',
      'https://watch.example.com/?a=1', 'https://watch.example.com/#a', 'https://ana@watch.example.com'])
      expect(() => readConfig({ PUBLIC_URL: bad }), bad).toThrow('PUBLIC_URL has to be an http or https address without a path')
  })

  test('PORT and TRUST_PROXY have to make sense', () => {
    for (const PORT of ['x', '0', '65536', '80.5']) expect(() => readConfig({ ...url, PORT })).toThrow('PORT')
    expect(() => readConfig({ ...url, TRUST_PROXY: 'maybe' })).toThrow('TRUST_PROXY')
    expect(readConfig({ ...url, TRUST_PROXY: 'off' }).TRUST_PROXY).toBe(false)
    expect(readConfig({ ...url, TRUST_PROXY: '', PORT: '' })).toMatchObject({ TRUST_PROXY: false, PORT: 8080 })
  })

  test('Google and Microsoft are set up whole or not at all', () => {
    expect(() => readConfig({ ...url, GOOGLE_CLIENT_ID: 'id' })).toThrow('GOOGLE_CLIENT_SECRET is missing')
    expect(() => readConfig({ ...url, ...google, GOOGLE_CLIENT_ID: '' })).toThrow('GOOGLE_CLIENT_ID is missing')
    expect(() => readConfig({ ...url, ...microsoft, MICROSOFT_CLIENT_SECRET: '' })).toThrow('MICROSOFT_CLIENT_SECRET is missing')
    expect(() => readConfig({ ...url, ...microsoft, MICROSOFT_CLIENT_ID: '' })).toThrow('MICROSOFT_CLIENT_ID is missing')
    expect(() => readConfig({ ...url, ...microsoft, MICROSOFT_TENANT: '' })).toThrow('MICROSOFT_TENANT is missing')
  })

  test('spaces around a value do not count', () => {
    const env = { PUBLIC_URL: ' https://watch.example.com\n', PORT: ' 3000 ', TRUST_PROXY: ' on ', DATA_DIR: '   ',
      MICROSOFT_CLIENT_ID: ' id ', MICROSOFT_CLIENT_SECRET: 'secret\n', MICROSOFT_TENANT: ' consumers ' }
    expect(readConfig(env)).toEqual({ PUBLIC_URL: 'https://watch.example.com', PORT: 3000, TRUST_PROXY: true,
      DATA_DIR: '/data', MICROSOFT_CLIENT_ID: 'id', MICROSOFT_CLIENT_SECRET: 'secret', MICROSOFT_TENANT: 'consumers' })
    expect(() => readConfig({ PUBLIC_URL: '  ' })).toThrow('PUBLIC_URL is missing')
  })

  test('the Microsoft tenant is consumers or an id', () => {
    for (const MICROSOFT_TENANT of ['consumers', '0f8fad5b-d9cb-469f-a165-70867728950e'])
      expect(readConfig({ ...url, ...microsoft, MICROSOFT_TENANT }).MICROSOFT_TENANT).toBe(MICROSOFT_TENANT)
  })

  test('several Microsoft tenants at once are refused', () => {
    for (const MICROSOFT_TENANT of ['common', 'organizations', 'Common', 'contoso', '0f8fad5b', 'a b.com',
      'example.com/v2.0', 'https://example.com', '../common', 'example.com?x=1'])
      expect(() => readConfig({ ...url, ...microsoft, MICROSOFT_TENANT })).toThrow("one tenant's id or consumers")
  })

  test('a domain name is refused, with where to find the id', () => {
    expect(() => readConfig({ ...url, ...microsoft, MICROSOFT_TENANT: 'example.onmicrosoft.com' }))
      .toThrow("the tenant's id is in the Entra admin center, under Overview, Tenant ID")
  })
})
