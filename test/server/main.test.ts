import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'

const main = join(import.meta.dirname, '../../server/main.ts')
const dirs: string[] = []
const children: ChildProcess[] = []
afterEach(() => {
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill('SIGKILL')
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function start(env: Record<string, string>) {
  const child = spawn(process.execPath, [main], { env: { PATH: process.env.PATH, ...env } })
  children.push(child)
  const out = { stdout: '', stderr: '' }
  child.stdout.on('data', chunk => { out.stdout += chunk })
  child.stderr.on('data', chunk => { out.stderr += chunk })
  const ended = new Promise<number | null>(resolve => child.on('close', resolve))
  return { child, out, ended }
}

const freePort = () => new Promise<number>((resolve) => {
  const server = createServer().listen(0, () => {
    const { port } = server.address() as { port: number }
    server.close(() => resolve(port))
  })
})

describe('main.ts', () => {
  test.each(['SIGTERM', 'SIGINT'] as const)('serves, and ends cleanly on %s', async (signal) => {
    const dir = mkdtempSync(join(tmpdir(), 'watchbill-'))
    dirs.push(dir)
    const port = await freePort()
    const data = join(dir, 'data')
    const { child, out, ended } = start({ PUBLIC_URL: `http://localhost:${port}`, PORT: String(port), DATA_DIR: data })
    await expect.poll(() => out.stdout, { timeout: 4000 }).toContain('Listening on port')
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/start`)
    expect(await res.json()).toEqual({ setup: true, google: false, microsoft: false })
    child.kill(signal)
    expect(await ended).toBe(0)
    expect(out.stderr).toBe('')
    expect(out.stdout).toContain('Setup code: ')
    // A closed database leaves no write-ahead log behind.
    expect(existsSync(join(data, 'watchbill.db'))).toBe(true)
    expect(existsSync(join(data, 'watchbill.db-wal'))).toBe(false)
  })

  test('a setting that is wrong is said in one line', async () => {
    const { out, ended } = start({})
    expect(await ended).toBe(1)
    expect(out.stderr).toBe('PUBLIC_URL is missing\n')
  })
})
