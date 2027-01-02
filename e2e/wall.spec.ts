// The real server with an empty folder, the simulator as the reporters, and one person after another
// in a real browser.
import { type BrowserContext, expect, type Page, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import type { Wall } from '../server/wall.ts'
import { type Served, serve } from './server.ts'

const PASSWORD = 'a long passphrase'

let served: Served
let url = ''

async function simulate(key: string, ...options: string[]) {
  const { output, ended } = served.run(['tools/simulate.ts', '--server', url, ...options], { WATCHBILL_KEY: key })
  return { code: await ended, text: output.text }
}

test.beforeAll(async () => {
  served = await serve()
  url = served.url
})

test.afterAll(() => served?.stop())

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
// What is behind a color that lets some of it through is mixed in.
function contrast(text: string, behind: string): number {
  const parts = (color: string) => {
    const [r, g, b, strength = 1] = color.match(/[\d.]+/g)!.map(Number)
    return { strength, rgb: [r!, g!, b!].map(n => (color.startsWith('color') ? n : n / 255)) }
  }
  const back = parts(behind).rgb
  const light = ({ strength, rgb }: ReturnType<typeof parts>) => {
    const [r, g, b] = rgb.map((n, i) => n * strength + back[i]! * (1 - strength))
      .map(n => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const [low, high] = [light(parts(text)), light(parts(behind))].sort((a, b) => a - b)
  return (high! + 0.05) / (low! + 0.05)
}

const wallOf = async (page: Page): Promise<Wall> => (await page.request.get(`${url}/api/v1/wall`)).json()

test('from an empty server to a wall that two people look at', async ({ browser }) => {
  test.setTimeout(150_000)
  const errors: string[] = []
  const owner = await watch(await browser.newContext({ viewport: { width: 1600, height: 1000 } }), errors)
  const tiles = owner.locator('main button.s, main button.cell')
  const grid = owner.locator('.matrix button.s')
  const panel = owner.getByRole('dialog')
  const { code } = served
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
      [...card.querySelectorAll('.path, .slot, .m, .foot, .where small')]
        .map(text => [getComputedStyle(text).color, getComputedStyle(card).backgroundColor] as const)))
    const ratios = colors.map(([text, behind]) => contrast(text, behind))
    expect(ratios.length).toBeGreaterThan(3)
    expect(Math.min(...ratios)).toBeGreaterThanOrEqual(4.5)
    await owner.emulateMedia({ colorScheme: 'light' })
  })

  await test.step('the empty part of the bar of a context can be seen on a card of any color', async () => {
    for (const colorScheme of ['dark', 'light'] as const) {
      await owner.emulateMedia({ colorScheme })
      const colors = await owner.locator('main button.s:has(.track)').evaluateAll(cards => cards.map(card =>
        [card.className, getComputedStyle(card.querySelector('.track')!).backgroundColor, getComputedStyle(card).backgroundColor] as const))
      for (const state of ['needs-you', 'stopped', 'done', 'working'])
        expect(colors.some(([name]) => name.includes(state)), state).toBe(true)
      for (const [name, track, behind] of colors) expect(contrast(track, behind), `${colorScheme}, ${name}`).toBeGreaterThan(1.3)
    }
  })

  await test.step('on a card the bar of a context is grey up to 70 %, since yellow means there that a person is needed', async () => {
    for (const colorScheme of ['dark', 'light'] as const) {
      await owner.emulateMedia({ colorScheme })
      const bars = await grid.locator('.fill').evaluateAll(all => all.map(bar => ({
        percent: parseInt(bar.textContent!, 10), color: getComputedStyle(bar.querySelector('u')!).backgroundColor,
        ground: getComputedStyle(bar.querySelector('.track')!).backgroundColor,
        card: getComputedStyle(bar.closest('.card')!).backgroundColor,
      })))
      expect(new Set(bars.map(b => b.percent >= 70))).toEqual(new Set([true, false]))
      for (const { percent, color, ground, card } of bars) {
        const [r, g, b] = color.match(/[\d.]+/g)!.map(Number)
        expect(r === g && g === b, `${percent} %: ${color}`).toBe(percent < 70)
        if (percent < 70) expect(contrast(color, card) / contrast(ground, card), `${percent} %`).toBeGreaterThan(1.5)
      }
    }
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

  await test.step('a card for each subscription, and a pressed one fades the sessions of the others, but none that needs its person', async () => {
    const strip = owner.getByRole('region', { name: 'Subscriptions' })
    await expect(strip.getByRole('button')).toHaveText([/^\d sessions: size of compaction not known$/, /4 sessions compact early$/, 'Ana', 'Bookstore Ltd', 'Orchard Ltd'])
    await expect(strip).toContainText(/1 session: account not known.*5 hours 62%.*7 days 81%.*€425 of €1,000 monthly/)
    const places = () => grid.evaluateAll(all => all.map(card => card.getBoundingClientRect().toJSON()))
    const before = await places()
    await strip.getByRole('button', { name: 'Bookstore Ltd' }).click()
    await owner.mouse.move(0, 0)
    const faded = async () => {
      const cards = await tiles.evaluateAll(all => all.map(card => ({
        needs: card.matches('.needs-you, .stopped, .early'), dim: card.matches('.dim'), opacity: getComputedStyle(card).opacity,
      })))
      // Of one that Claude compacts too early all fades but the warning.
      const early = await owner.locator('main .dim.early:is(.card, .cell):not(.needs-you, .stopped)').evaluateAll(all => all.map((card) => {
        const strength = (e: Element): number => Number(getComputedStyle(e).opacity) * (e === card ? 1 : strength(e.parentElement!))
        return [strength(card.querySelector('.warns')!), strength(card.querySelector('b, span')!)]
      }))
      expect(early.length).toBeGreaterThan(0)
      for (const one of early) expect(one).toEqual([1, 0.3])
      expect(cards.filter(c => c.dim && c.needs).length).toBeGreaterThan(1)
      expect(cards.filter(c => c.dim && !c.needs).length).toBeGreaterThan(1)
      // What sends no signal is fainter by itself.
      for (const { needs, dim, opacity } of cards) expect(opacity).toBe(dim && !needs ? '0.3' : '1')
    }
    await faded()
    expect(await places()).toEqual(before)
    await view(owner, 'Who needs me first') // the list and the small map
    await owner.mouse.move(0, 0)
    await faded()
    await view(owner, 'Grid and list')
    // By the keyboard too.
    await strip.getByRole('button', { name: 'Bookstore Ltd' }).focus()
    await owner.keyboard.press('Space')
    await expect(owner.locator('main .dim')).toHaveCount(0)
  })

  await test.step('the list by context, which stays for the next visit', async () => {
    const list = owner.getByRole('region', { name: 'Context' })
    await owner.getByRole('group', { name: 'List' }).getByRole('button', { name: /^Context, \d nearly full$/ }).click()
    await expect(list.getByRole('button')).toHaveCount(24)
    await expect(list).toContainText('1 session tells no context') // the one that was reported anew, without details
    // First those that Claude compacts too early, and then the fullest.
    await expect(list.getByRole('button').nth(3)).toContainText('Claude compacts near 400k, and others of yours near 1M')
    await expect(list.getByRole('button').nth(4)).toContainText('97%')
    await owner.reload()
    await expect(list.getByRole('button').nth(4)).toContainText('97%')
    await owner.getByRole('group', { name: 'List' }).getByRole('button', { name: 'Go here next' }).click()
  })

  await test.step('an old page loads anew when nobody uses it, and never into a server that is down', async () => {
    const MINUTE = 60_000
    const old = await owner.context().newPage()
    await old.clock.install()
    let [loads, version, down] = [0, 'one', false]
    await old.route(/\/api\/v1\/(?!events)/, async (route) => {
      const response = await route.fetch()
      await route.fulfill({ response, headers: { ...response.headers(), 'x-watchbill-version': version } })
    })
    await old.route(`${url}/`, route => down ? route.fulfill({ status: 502, body: 'Bad gateway' }) : route.continue())
    await old.goto(url)
    const first = old.locator('.matrix button.s').first()
    await expect(first).toBeVisible()
    old.on('load', () => { loads++ })
    // Time goes on in steps, so that what is asked for between them gets its answer, and no further than to a load.
    const pass = async (minutes: number) => {
      const before = loads
      for (let i = 0; i < minutes * 2 && loads === before; i++) {
        await old.clock.runFor(MINUTE / 2)
        await old.waitForTimeout(100)
      }
    }
    await first.click() // the panel is open, and the pointer stays where it is
    version = 'two'
    await pass(8)
    expect(loads).toBe(0)
    await old.keyboard.press('Escape')
    await expect(first).toBeFocused()
    down = true
    await pass(8)
    expect(loads).toBe(0)
    down = false
    await pass(2)
    expect(loads).toBe(1)
    await expect(first).toBeVisible()
    // Once more only after 10 minutes, whatever the server says.
    version = 'three'
    await pass(5)
    expect(loads).toBe(1)
    await pass(7)
    expect(loads).toBe(2)
    await old.close()
  })

  await test.step('the wall comes compressed', async () => {
    const answer = owner.waitForResponse(`${url}/api/v1/wall`)
    await owner.reload()
    expect((await answer).headers()['content-encoding']).toBe('gzip')
    await expect(grid.first()).toBeVisible()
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
    const running = served.run(['tools/simulate.ts', '--server', url, '--every', '3', '--seed', '7'], { WATCHBILL_KEY: key })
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
      const { output, ended } = served.run([...args], env)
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
      await expect(ana.locator('main')).not.toContainText(/[$€]\d|CPU|Lantern|LAMP-/)
      await expect(ana.locator('body')).not.toContainText(/workstation|macbook|\bmini\b|homeserver/)
      // Nothing of Marko's accounts and contexts, and no place for it. The note of the team names them.
      await expect(ana.getByRole('region', { name: 'Subscriptions' })).toHaveCount(0)
      await expect(ana.getByRole('group', { name: 'List' })).toHaveCount(0)
      await expect(ana.locator('.early, .warns, .subhead')).toHaveCount(0)
      await expect(ana.locator('main .foot, main .footed')).toHaveCount(0)
      await expect(ana.locator('body')).not.toContainText(/\d%|5 hours|7 days|Opus|Sonnet|Enterprise|Ltd/)
      // Why a session of Marko's waits or stopped. The simulator of Ana sends no reason either.
      await expect(ana.locator('body')).not.toContainText(/Asks |Wants |Waits for|Usage limit|Error from/)
    }
  })

  expect(errors).toEqual([])
})
