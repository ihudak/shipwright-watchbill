import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'

const main = join(import.meta.dirname, '../../server/main.ts')
const dirs: string[] = []
const children: ChildProcess[] = []
const sockets: Socket[] = []
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.destroy()
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill('SIGKILL')
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function start(env: Record<string, string>, args: string[] = []) {
  const child = spawn(process.execPath, [main, ...args], { env: { PATH: process.env.PATH, ...env } })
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
    expect(await res.json()).toEqual({ setup: true, google: false, microsoft: false, versions: [1] })
    child.kill(signal)
    expect(await ended).toBe(0)
    expect(out.stderr).toBe('')
    expect(out.stdout).toContain('Setup code: ')
    // A closed database leaves no write-ahead log behind.
    expect(existsSync(join(data, 'watchbill.db'))).toBe(true)
    expect(existsSync(join(data, 'watchbill.db-wal'))).toBe(false)
  })

  // A running server, and a connection to it that sends nothing.
  async function held(args: string[]) {
    const dir = mkdtempSync(join(tmpdir(), 'watchbill-'))
    dirs.push(dir)
    const port = await freePort()
    const url = `http://127.0.0.1:${port}/api/v1/start`
    const server = start({ PUBLIC_URL: `http://localhost:${port}`, PORT: String(port), DATA_DIR: dir }, args)
    await expect.poll(() => server.out.stdout, { timeout: 4000 }).toContain('Listening on port')
    const socket = connect(port, '127.0.0.1').on('error', () => {})
    sockets.push(socket)
    await new Promise(resolve => socket.on('connect', resolve))
    await fetch(url) // connections are taken in order, so the server has the silent one now
    return { ...server, url, dir }
  }

  test('a silent connection holds the stop up only until the deadline', async () => {
    const { child, out, ended, dir } = await held(['200'])
    child.kill('SIGTERM')
    expect(await ended).toBe(0)
    expect(out.stderr).toBe('')
    expect(existsSync(join(dir, 'watchbill.db-wal'))).toBe(false)
  })

  test('a second signal stops at once', async () => {
    const { child, out, ended, url } = await held(['60000'])
    child.kill('SIGINT')
    // Two signals sent together can arrive as one: the first has been acted on when no one is let in.
    await expect.poll(() => fetch(url).then(() => 'open', () => 'closed')).toBe('closed')
    expect(child.exitCode).toBeNull()
    child.kill('SIGINT')
    expect(await ended).toBe(0)
    expect(out.stderr).toBe('')
  })

  test('a setting that is wrong is said in one line', async () => {
    const { out, ended } = start({})
    expect(await ended).toBe(1)
    expect(out.stderr).toBe('PUBLIC_URL is missing\n')
  })
})
