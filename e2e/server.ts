// The real server over an empty folder of its own, for the tests in a browser.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect } from '@playwright/test'

const root = join(import.meta.dirname, '..')

// The newest change in a folder or a file.
const changed = (path: string): number => statSync(path).isDirectory()
  ? Math.max(0, ...readdirSync(path).map(name => changed(join(path, name))))
  : statSync(path).mtimeMs

// The pages are built where there are none, or where what they are built from is newer.
function buildPages(): void {
  const built = join(root, 'dist', 'index.html')
  const sources = ['web', 'contract', 'server/oidc-errors.ts', 'vite.config.ts'].map(name => changed(join(root, name)))
  if (!existsSync(built) || statSync(built).mtimeMs < Math.max(...sources))
    execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'pipe' })
}

const freePort = () => new Promise<number>((done) => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address() as { port: number }
    probe.close(() => done(port))
  })
})

export type Served = Awaited<ReturnType<typeof serve>>

// code: for the setup. run: a program of this repository, which stop ends with the server.
export async function serve() {
  buildPages()
  const children: ChildProcess[] = []

  // With what it has written so far and how it ends.
  function run(args: string[], env: Record<string, string> = {}) {
    // No more of the environment than this: a setting of whoever runs the test must not change it.
    const child = spawn(process.execPath, args, { cwd: root, env: { PATH: process.env.PATH, ...env } })
    children.push(child)
    const output = { text: '' }
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { output.text += data })
    const ended = new Promise<number | null>(done => child.on('close', done))
    return { child, output, ended }
  }

  const folder = mkdtempSync(join(tmpdir(), 'watchbill-e2e-'))
  async function stop(): Promise<void> {
    for (const child of [...children].reverse()) {
      if (child.exitCode !== null || child.signalCode !== null) continue
      const ended = new Promise(done => child.on('close', done))
      child.kill(child === children[0] ? 'SIGTERM' : 'SIGKILL') // the server is the first
      await ended
    }
    rmSync(folder, { recursive: true, force: true })
  }

  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const { output } = run(['server/main.ts'], { PORT: String(port), DATA_DIR: folder, PUBLIC_URL: url })
  try {
    await expect.poll(() => output.text).toContain('Listening')
  } catch (error) {
    await stop()
    throw error
  }
  return { url, code: /Setup code: (\S+)/.exec(output.text)![1]!, run, stop }
}
