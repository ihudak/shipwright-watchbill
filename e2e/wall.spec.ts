// The real server with an empty folder, the simulator as the reporters, and one person after another
// in a real browser.
import { type BrowserContext, expect, type Page, test } from '@playwright/test'
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Wall } from '../server/wall.ts'

const root = join(import.meta.dirname, '..')
const PASSWORD = 'a long passphrase'

let server: ChildProcess | undefined
let folder: string | undefined
let url = ''
let code = ''
const children: ChildProcess[] = []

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

// A program of this repository, with what it has written so far and how it ends.
function run(args: string[], env: Record<string, string> = {}) {
  // No more of the environment than this: a setting of whoever runs the test must not change it.
  const child = spawn(process.execPath, args, { cwd: root, env: { PATH: process.env.PATH, ...env } })
  children.push(child)
  const output = { text: '' }
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { output.text += data })
  const ended = new Promise<number | null>(done => child.on('close', done))
  return { child, output, ended }
}

async function simulate(key: string, ...options: string[]) {
  const { output, ended } = run(['tools/simulate.ts', '--server', url, ...options], { WATCHBILL_KEY: key })
  return { code: await ended, text: output.text }
}

test.beforeAll(async () => {
  buildPages()
  folder = mkdtempSync(join(tmpdir(), 'watchbill-e2e-'))
  const port = await freePort()
  url = `http://127.0.0.1:${port}`
  const started = run(['server/main.ts'], { PORT: String(port), DATA_DIR: folder, PUBLIC_URL: url })
  server = started.child
  await expect.poll(() => started.output.text).toContain('Listening')
  code = /Setup code: (\S+)/.exec(started.output.text)![1]!
})

test.afterAll(async () => {
  for (const child of [...children].reverse()) {
    if (child.exitCode !== null || child.signalCode !== null) continue
    const ended = new Promise(done => child.on('close', done))
    child.kill(child === server ? 'SIGTERM' : 'SIGKILL')
    await ended
  }
  if (folder) rmSync(folder, { recursive: true, force: true })
})

// Every error of the browser's console, and every breach of the Content-Security-Policy. Two answers
// are meant to be refusals, and the browser writes each of them down.
async function watch(context: BrowserContext, found: string[]): Promise<Page> {
  await context.addInitScript(() => document.addEventListener('securitypolicyviolation',
    e => console.error(`Content-Security-Policy: ${e.violatedDirective} ${e.blockedURI}`)))
  const page = await context.newPage()
  page.on('pageerror', error => found.push(error.message))
  page.on('console', (message) => {
    const text = message.text()
    if (message.type() !== 'error' && !text.includes('Content-Security-Policy')) return
    const { url: from } = message.location()
    const meant = (text.includes('401') && from === `${url}/api/v1/me`)
      || (text.includes('403') && from === `${url}/api/v1/setup`)
    if (!meant) found.push(`${text} ${from}`)
  })
  return page
}

const view = async (page: Page, name: string) => {
  const button = page.getByRole('group', { name: 'View' }).getByRole('button', { name })
  await button.click()
  await expect(button).toHaveAttribute('aria-pressed', 'true')
}

async function makeKey(page: Page, name: string): Promise<string> {
  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Keys' }).click()
  await page.getByLabel('Name').fill(name)
  await page.getByRole('button', { name: 'Make a key' }).click()
  return (await page.getByRole('group', { name: `The key ${name}` }).locator('code').last().textContent())!
}

// How well one color is read on another. Each as a browser gives it: rgb(35, 35, 37), or
// color(srgb 0.3 0.2 0.1) for a mix of colors.
function contrast(text: string, behind: string): number {
  const light = (color: string) => {
    const numbers = color.match(/[\d.]+/g)!.map(Number).slice(0, 3)
    const [r, g, b] = numbers.map(n => (color.startsWith('color') ? n : n / 255))
      .map(n => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const [low, high] = [light(text), light(behind)].sort((a, b) => a - b)
  return (high! + 0.05) / (low! + 0.05)
}

const wallOf = async (page: Page): Promise<Wall> => (await page.request.get(`${url}/api/v1/wall`)).json()

test('from an empty server to a wall that two people look at', async ({ browser }) => {
  const errors: string[] = []
  const owner = await watch(await browser.newContext({ viewport: { width: 1600, height: 1000 } }), errors)
  const tiles = owner.locator('main button.s, main button.cell')
  const grid = owner.locator('.matrix button.s')
  const panel = owner.getByRole('dialog')
  let key = ''

  await test.step('setup refuses a wrong code and takes the right one', async () => {
    await owner.goto(url)
    await expect(owner).toHaveURL(`${url}/setup`)
    await owner.getByLabel('Setup code').fill(`${code.startsWith('A') ? 'B' : 'A'}${code.slice(1)}`)
    await owner.getByLabel('Name', { exact: true }).fill('Marko')
    await owner.getByRole('textbox', { name: 'E-mail address' }).fill('marko@example.com')
    await owner.getByLabel('Password').fill(PASSWORD)
    await owner.getByRole('radio', { name: /A team/ }).check()
    await owner.getByRole('button', { name: 'Create the admin' }).click()
    await expect(owner.getByRole('alert')).toHaveText('This is not the setup code in the log of the server')
    await owner.getByLabel('Setup code').fill(code)
    await owner.getByRole('button', { name: 'Create the admin' }).click()
    await expect(owner.getByRole('region', { name: 'Connect a machine' })).toBeVisible()
  })

  await test.step('one round of the simulator puts 25 sessions on 4 machines', async () => {
    key = await makeKey(owner, 'simulator')
    const once = await simulate(key, '--once')
    expect(once).toEqual({ code: 0, text: 'Round 1: 25 sessions from 5 reporters\n' })
    await owner.getByRole('link', { name: 'Watchbill' }).click()
    await expect(grid).toHaveCount(25)
    for (const machine of ['workstation', 'macbook', 'mini', 'homeserver'])
      await expect(owner.getByRole('region', { name: machine })).toBeVisible()
    await expect(owner.getByRole('region', { name: 'Go here next' }).getByRole('button')).toHaveCount(9)
  })

  await test.step('a card cuts what stands before the repository, and the repository last', async () => {
    const paths = await owner.locator('main .path:has(strong)').evaluateAll(all => all.map((path) => {
      const box = path.getBoundingClientRect()
      const name = path.querySelector('strong')!
      const own = name.getBoundingClientRect()
      return {
        whole: name.scrollWidth <= name.clientWidth && own.left >= box.left - 0.5 && own.right <= box.right + 0.5,
        fits: name.scrollWidth <= box.width + 0.5,
        cut: box.width < 130, // the narrow cards of the grid, where something has to go
        apart: [...path.parentElement!.children]
          .every(other => other === path || other.getBoundingClientRect().bottom <= box.top + 0.5
            || other.getBoundingClientRect().top >= box.bottom - 0.5),
      }
    }))
    expect(paths.some(p => p.cut && p.fits)).toBe(true)
    expect(paths.filter(p => p.fits && !p.whole)).toEqual([])
    expect(paths.filter(p => !p.apart)).toEqual([]) // on a line of its own: no command reads as part of the name
  })

  await test.step('in the dark, the small grey text on a yellow card can be read', async () => {
    await owner.emulateMedia({ colorScheme: 'dark' })
    const colors = await owner.locator('main button.s.needs-you').evaluateAll(cards => cards.flatMap(card =>
      [...card.querySelectorAll('.path, .slot, .m, .where small')]
        .map(text => [getComputedStyle(text).color, getComputedStyle(card).backgroundColor] as const)))
    const ratios = colors.map(([text, behind]) => contrast(text, behind))
    expect(ratios.length).toBeGreaterThan(3)
    expect(Math.min(...ratios)).toBeGreaterThanOrEqual(4.5)
    await owner.emulateMedia({ colorScheme: 'light' })
  })

  await test.step('every view shows them', async () => {
    await view(owner, 'Paper drawing')
    await expect(tiles).toHaveCount(25)
    await view(owner, 'Who needs me first')
    await expect(owner.locator('main button.cell')).toHaveCount(25)
    await view(owner, 'By project')
    for (const project of ['Lantern', 'Orchard', 'Bookstore', 'No project'])
      await expect(owner.getByRole('region', { name: project })).toBeVisible()
    await expect(tiles).toHaveCount(25)
    await view(owner, 'Team')
    await expect(owner.getByRole('region', { name: 'Orchard' })).toBeVisible()
    await expect(owner.getByRole('region', { name: 'Lantern' })).toBeVisible()
    await view(owner, 'Grid and list')
    await expect(grid).toHaveCount(25)
  })

  await test.step('a picked repository never lets a session that needs its person, or has stopped, fade', async () => {
    await view(owner, 'Team')
    const bookstore = owner.getByRole('region', { name: 'Bookstore' })
    const pick = bookstore.getByRole('button', { name: /^bookstore-web / })
    await pick.click()
    // One that is dimmed turns to Stopped while the button is pressed.
    const wall = await wallOf(owner)
    const turns = wall.sessions.find(s => s.epic?.key === 'BOOK-1-01')!
    const sent = await fetch(`${url}/api/v1/report`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        v: 1,
        reporter: { id: randomUUID(), seq: 1, version: '0.1.0', scope: 'everything' },
        projects: [{ id: turns.project, name: 'Bookstore', key: 'wbp_example-bookstore' }],
        sessions: [{
          id: turns.id, kind: 'interactive', state: 'stopped', since: new Date().toISOString(),
          startedAt: turns.startedAt, summary: turns.summary, project: turns.project, repo: 'bookstore-api',
          epic: turns.epic, command: turns.command,
        }],
        ended: [],
      }),
    })
    expect(sent.status).toBe(200)
    await expect(bookstore.locator('button.s.dim.stopped')).toHaveCount(1)
    await owner.mouse.move(0, 0) // a card under the mouse is shown in full

    for (const colorScheme of ['light', 'dark'] as const) {
      await owner.emulateMedia({ colorScheme })
      const cards = await bookstore.locator('button.s.dim:is(.needs-you, .stopped)').evaluateAll(all => all.map((card) => {
        // How much of an element shows through all that holds it.
        const strength = (element: Element | null): number =>
          element ? Number(getComputedStyle(element).opacity) * strength(element.parentElement) : 1
        const style = getComputedStyle(card)
        const texts = [...card.querySelectorAll('*')].filter(e => !e.closest('.unseen, i, em')
          && [...e.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent!.trim()))
        return {
          behind: style.backgroundColor,
          edge: style.borderTopColor,
          sign: getComputedStyle(card.querySelector('.st i')!).backgroundColor,
          word: getComputedStyle(card.querySelector('.st')!).color,
          others: getComputedStyle(card.querySelector('b')!).color,
          strength: Math.min(...[...texts, card.querySelector('.st i')!].map(strength)),
          texts: texts.map(e => getComputedStyle(e).color),
        }
      }))
      expect(cards.length).toBeGreaterThanOrEqual(2)
      for (const card of cards) {
        expect(card.strength).toBe(1)
        expect(card.edge).toBe(card.sign) // the color of the state, whole
        expect(contrast(card.word, card.behind)).toBeGreaterThanOrEqual(4.5)
        expect(card.others).not.toBe(card.word) // the rest steps back
        for (const text of card.texts) expect(contrast(text, card.behind)).toBeGreaterThanOrEqual(4.5)
      }
    }
    await owner.emulateMedia({ colorScheme: 'light' })
    // The others do fade: with the other repository picked, some that work are dimmed.
    await bookstore.getByRole('button', { name: /^bookstore-api / }).click()
    await owner.mouse.move(0, 0)
    await expect(bookstore.locator('button.s.dim.working').first()).toHaveCSS('opacity', '0.3')
    await bookstore.getByRole('button', { name: /^bookstore-api / }).click()
    await expect(bookstore.locator('button.s.dim')).toHaveCount(0)
    await view(owner, 'Grid and list')
  })

  await test.step('a panel opens and closes with the keyboard', async () => {
    const first = grid.first()
    await owner.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Team' }).focus()
    await expect(async () => {
      await owner.keyboard.press('Tab')
      await expect(first).toBeFocused({ timeout: 100 })
    }).toPass()
    await owner.keyboard.press('Enter')
    await expect(panel).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Close' })).toBeFocused()
    await owner.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    await expect(first).toBeFocused()
  })

  await test.step('a report changes a state, and the page follows without a reload', async () => {
    await owner.evaluate(() => { document.body.dataset.loaded = 'once' })
    const wall = await wallOf(owner)
    const before = wall.sessions.find(s => s.summary === 'Writing the tests for group 2')!
    const reason = 'Asks whether to keep the old table'
    const tile = grid.filter({ hasText: 'LAMP-6-03' })
    await expect(tile).toHaveClass(/working/)
    const sent = await fetch(`${url}/api/v1/report`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        v: 1,
        reporter: { id: randomUUID(), seq: 1, version: '0.1.0', scope: 'everything' },
        machine: { name: 'workstation', os: 'openSUSE Tumbleweed', arch: 'x86_64', cores: 24, memoryBytes: 64 * 2 ** 30 },
        projects: [],
        sessions: [{
          id: before.id, kind: 'interactive', state: 'needs-you', since: new Date().toISOString(),
          startedAt: before.startedAt, summary: before.summary, reason,
          epic: { key: 'LAMP-6-03' }, place: before.place,
        }],
        ended: [],
      }),
    })
    expect(sent.status).toBe(200)
    await expect(tile).toHaveClass(/needs-you/)
    await expect(tile.locator('.t span')).toHaveText([reason, before.summary])
    await expect(tile).toContainText('Needs you')
    expect(await owner.evaluate(() => document.body.dataset.loaded)).toBe('once')
  })

  await test.step('the simulator goes on by itself, and Ctrl-C sends no goodbye', async () => {
    const running = run(['tools/simulate.ts', '--server', url, '--every', '3', '--seed', '7'], { WATCHBILL_KEY: key })
    await expect.poll(() => running.output.text, { timeout: 10_000 }).toContain('Round 2:')
    await expect(owner.getByText('Asks whether to keep the old table')).toHaveCount(0) // taken over again
    running.child.kill('SIGINT')
    expect(await running.ended).toBe(0)
    expect(running.output.text.endsWith('Stopped without a goodbye: the sessions turn grey in two minutes\n')).toBe(true)
    const wall = await wallOf(owner)
    expect(wall.machines.map(m => m.signal)).toEqual(['live', 'live', 'live', 'live'])
  })

  await test.step('a mistake gives one plain line and exit code 2', async () => {
    const at = ['tools/simulate.ts', '--server', url, '--once']
    for (const [args, env, line] of [
      [at, { WATCHBILL_KEY: 'wbk_wrong' }, 'The server refused the key'],
      [at, {}, 'The key is missing: give --key or set WATCHBILL_KEY'],
      [['tools/simulate.ts', '--key', 'wbk_any'], {}, 'The server is missing: give --server <address>'],
      [[...at, '--loud'], {}, "Unknown option '--loud'"],
      [['tools/simulate.ts', '--server', '--once'], {}, "Option '--server' argument is ambiguous"],
      [[...at, '--key', '-abc'], {}, "Option '--key' argument is ambiguous"],
      [[...at, '--every', '1'], { WATCHBILL_KEY: 'wbk_any' }, '--every has to be from 3 to 60 seconds'],
    ] as const) {
      const { output, ended } = run([...args], env)
      expect([await ended, output.text]).toEqual([2, `${line}\n`])
    }
  })

  await test.step('an invited person sees the work of their projects, and nothing else of the other', async () => {
    await owner.getByRole('link', { name: 'People' }).click()
    await owner.getByRole('textbox', { name: 'E-mail address' }).fill('ana@example.com')
    await owner.getByLabel('Name, if you like').fill('Ana')
    await owner.getByRole('button', { name: 'Make a link' }).click()
    const link = (await owner.getByRole('group', { name: 'Invitation of ana@example.com' }).locator('code').textContent())!

    const ana = await watch(await browser.newContext({ viewport: { width: 1600, height: 1000 } }), errors)
    await ana.goto(link)
    await ana.getByLabel('Password').fill(PASSWORD)
    await ana.getByRole('button', { name: 'Join' }).click()
    await expect(ana.getByRole('region', { name: 'Connect a machine' })).toBeVisible()
    const anaKey = await makeKey(ana, 'laptop')
    expect((await simulate(anaKey, '--once', '--scope', 'work')).code).toBe(0)

    await ana.getByRole('link', { name: 'Watchbill' }).click()
    await view(ana, 'Team')
    const orchard = ana.getByRole('region', { name: 'Orchard' })
    await expect(orchard).toContainText('2 people')
    await expect(orchard).toContainText('Marko')
    await expect(ana.getByRole('region', { name: 'Lantern' })).toHaveCount(0)

    const wall = await wallOf(ana)
    expect(wall.machines).toEqual([])
    const theirs = wall.sessions.filter(s => !s.mine)
    expect(theirs.length).toBeGreaterThan(0)
    for (const s of wall.sessions) {
      expect(Object.keys(s)).not.toContain('details')
      expect(Object.keys(s)).not.toContain('machine')
      expect(Object.keys(s)).not.toContain('place')
      expect(Object.keys(s)).not.toContain('reason')
    }

    // Who works in which repository, and of the others' folders nothing.
    await expect(orchard.getByRole('button').filter({ hasText: 'Marko' }).locator('.chip').first()).toHaveText('orchard-app')
    await expect(orchard.getByRole('button').filter({ hasText: 'Marko' }).locator('.path')).toHaveCount(0)
    expect(JSON.stringify(wall)).not.toContain('/home/')

    const markos = orchard.getByRole('button').filter({ hasText: 'Marko' }).first()
    const work = (await markos.locator('b').allTextContents()).join(' · ')
    await markos.click()
    await expect(ana.getByRole('dialog').getByRole('heading', { name: work })).toBeVisible()
    await expect(ana.getByRole('dialog')).not.toContainText(/Cost|\$|Machine|Folder|CPU|Memory/)
    await ana.keyboard.press('Escape')
    // Its owner is shown all of it in the panel of the same session.
    await view(owner, 'Team')
    // The Epic and the command, between which one's own card has the repository.
    const [epic, command] = work.split(' · ')
    await owner.getByRole('region', { name: 'Orchard' }).getByRole('button')
      .filter({ hasText: epic }).filter({ hasText: command }).filter({ hasText: 'You' }).click()
    await expect(panel.getByRole('heading', { name: work })).toBeVisible()
    for (const shown of ['Machine', 'Cost', /\$\d+\.\d\d/]) await expect(panel).toContainText(shown)
    for (const name of ['Grid and list', 'Paper drawing', 'Who needs me first', 'By project', 'Team']) {
      await view(ana, name)
      await expect(ana.locator('main')).not.toContainText(/\$\d|CPU|Lantern|LAMP-/)
      await expect(ana.locator('body')).not.toContainText(/workstation|macbook|\bmini\b|homeserver/)
      // Why a session of Marko's waits or stopped. The simulator of Ana sends no reason either.
      await expect(ana.locator('body')).not.toContainText(/Asks |Wants |Waits for|Usage limit|Error from/)
    }
  })

  expect(errors).toEqual([])
})
