// The wall at every width of a window. It stands for a real desk: a person looks at it and knows where to
// go, so the order has to hold, and nothing may be cut or hidden.
import { type Browser, expect, type Page, test } from '@playwright/test'
import type { Wall } from '../server/wall.ts'
import { serve } from './server.ts'
import {
  accountsAre, ending, freed, loud, loudInPlace, type Look, NOBODY, ORCHARD, quiet, quietInProject, type WallName, WALLS,
} from './walls.ts'

const WIDTHS = [390, 800, 1100, 1400, 1706, 2560]
const REM = 16
// The system's own, two wide ones, and the widest that every system has. WIDE stands for the fonts of other
// systems: what fits here by a hair does not fit there. Where DejaVu Sans is missing, another takes its place,
// and its letters stand apart all the same.
const WIDE = '"DejaVu Sans", Verdana, sans-serif'
const FONTS = ['system-ui', 'Verdana, "DejaVu Sans", sans-serif', 'monospace', WIDE]
const inFont = (page: Page, font: string) => page.evaluate(([family, apart]) => {
  // A style sheet made by a script, since the policy of the page forbids any other.
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(`body { font-family: ${family} } ${apart ? '* { letter-spacing: .04em }' : ''}`)
  document.adoptedStyleSheets = [sheet]
}, [font, font === WIDE] as const)

// A server of its own with this wall on it, and the page of its owner. report: another look of the wall.
async function open(browser: Browser, name: WallName) {
  const served = await serve()
  const page = await browser.newPage()
  const ask = async (method: 'post' | 'put', path: string, data: object) => {
    const answer = await page.request[method](`${served.url}/api/v1${path}`, { data })
    expect(answer.ok(), path).toBe(true)
    return answer.json()
  }
  await ask('post', '/setup', {
    code: served.code, name: 'Marko', email: 'marko@example.com', password: 'a long passphrase', team: false,
  })
  const { key } = await ask('post', '/keys', { name: 'wall' })
  const next = WALLS[name]()
  async function report(look?: Look, busy?: boolean) {
    for (const body of next(Date.now(), look, busy)) {
      const answer = await fetch(`${served.url}/api/v1/report`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
      })
      expect(answer.status).toBe(200)
    }
  }
  await report()
  const wall: Wall = await (await page.request.get(`${served.url}/api/v1/wall`)).json()
  return {
    page, wall, report, ask, close: async () => { await page.close(); await served.stop() },
    show: async (view: 'grid' | 'paper' | 'needs-me' | 'project' | 'team') => {
      await ask('put', '/me', { view })
      await page.goto(served.url)
      await expect(page.locator('main section').first()).toBeVisible()
    },
  }
}

type Box = { left: number; top: number; right: number; bottom: number }
type Desk = Box & { label: string; cards: (Box & { place: string })[] }
type Machine = Box & { name: string; load: Box; desks: Desk[]; cards: number }

// What a person sees of the wall, in the order of the page.
const look = (page: Page) => page.evaluate(() => {
  const main = document.querySelector('main')!
  const box = (e: Element) => {
    const { left, top, right, bottom } = e.getBoundingClientRect()
    return { left, top: top + scrollY, right, bottom: bottom + scrollY }
  }
  const all = (from: Element, what: string) => [...from.querySelectorAll(what)]
  // The heads and the labels go by giving them, or the line that holds them, no height.
  const seen = (e: Element) => [e, e.closest('.heads .line') ?? e, e.closest('.spare') ?? e].every((one) => {
    const { width, height } = one.getBoundingClientRect()
    return width > 1 && height > 1
  })

  // Whatever holds something on the wall, and every text that is never shortened.
  const whole = '.sub, .limit, .mach, .host, .body, .place, .desk, .flat, button, .mini, .loads, h2, .card > *, .top > *'
  const texts = '.load > *, .verdict span, .dl, .ch, .host > .slot, h2, .limit .words, .counts > *'
  const cut = all(main, `${whole}, ${texts}`).filter(seen).flatMap((e) => {
    const own = e.getBoundingClientRect()
    const name = `${e.className || e.tagName} ${e.textContent!.slice(0, 30)}`
    if (own.left < 0 || own.right > innerWidth) return [`${name}: outside the window`]
    if (e.matches(texts) && e.scrollWidth > e.clientWidth && e.clientWidth) return [`${name}: shortened`]
    for (let up = e.parentElement!; up !== document.body; up = up.parentElement!) {
      const { left, right, top, bottom } = up.getBoundingClientRect()
      if (getComputedStyle(up).overflowX !== 'visible'
        && (own.left < left - 1 || own.right > right + 1 || own.top < top - 1 || own.bottom > bottom + 1))
        return [`${name}: cut by ${up.className}`]
    }
    return []
  })
  // In the grid the sentence on a machine has two lines and no more, so that it moves no card. Its title has all.
  for (const e of all(main, '.verdict'))
    if ((e as HTMLElement).title !== e.querySelector('.st > span')!.textContent) cut.push(`${e.textContent}: without its title`)
  // A name of 16 characters in a card of 9 rem is there in full.
  for (const e of all(main, '.path strong'))
    if (e.textContent!.length <= 16 && e.closest('button')!.clientWidth >= 9 * 16 - 2 && e.scrollWidth > e.clientWidth)
      cut.push(`${e.textContent}: shortened`)

  // What stands before it goes as a whole where there is no room: a rest of it reads like another path.
  for (const e of all(main, '.path.split > span')) {
    const [own, path] = [e.getBoundingClientRect(), e.parentElement!.getBoundingClientRect()]
    if (own.top < path.bottom - 1 && own.width && own.width < 16 && e.scrollWidth > e.clientWidth)
      cut.push(`${e.parentElement!.textContent}: a rest of ${own.width} px`)
  }

  const list = main.querySelector('.side')
  return {
    cut,
    // Lines of a card that it does not hold.
    lost: cut.filter(text => / cut by (top|s card)/.test(text)),
    // The subscriptions with their places, and every card.
    subs: all(main, '.sub, .sub .limits').map(box),
    every: all(main, '.card').map(box),
    sideways: [document.scrollingElement!, ...all(document.body, '*')]
      .filter(e => e === document.scrollingElement ? e.scrollWidth > innerWidth
        : /auto|scroll/.test(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth).map(e => e.className || e.tagName),
    heads: all(main, '.ch').filter(seen).map(e => ({ ...box(e), text: e.textContent! })),
    labels: all(main, '.place .dl').filter(seen).length,
    list: list && box(list),
    // A machine that is one row, and in the grid its load and its desktops side by side.
    machines: all(main, '.mach, section.row').map((m): Machine => ({
      ...box(m), name: m.getAttribute('aria-label')!, load: box(m.querySelector('.host')!), cards: all(m, 'button').length,
      desks: all(m, '.place[role=group]').filter(seen).map(d => ({
        ...box(d.querySelector('.desk')!), label: d.getAttribute('aria-label')!,
        cards: all(d, 'button').map(b => ({ ...box(b), place: /S\d+D\d+P\d+/.exec((b as HTMLElement).title)![0] })),
      })),
    })),
  }
})
type Seen = Awaited<ReturnType<typeof look>>

// Side by side, or the second below the first: as they are read.
const follows = (a: Box, b: Box) => a.right <= b.left + 0.1 ? a.top < b.bottom && b.top < a.bottom : a.bottom <= b.top + 0.1
const inOrder = (boxes: Box[]) => boxes.every((b, i) => !i || follows(boxes[i - 1]!, b))
const rows = (boxes: Box[]) => new Set(boxes.map(b => Math.round(b.top))).size
const screenOf = (d: Desk) => /screen (\d+)/i.exec(d.label)?.[1] ?? '1'
const byScreen = (m: Machine) => [...Map.groupBy(m.desks, screenOf).values()]

// The desktops that a machine shows by itself: on each of its screens from the first that any machine uses
// to the last that it uses itself.
function ownDesks(wall: Wall, here: Wall['sessions']): [string, number][] {
  const on = (sessions: Wall['sessions'], screen: number) =>
    sessions.flatMap(s => s.place?.screen === screen ? [s.place.desktop] : [])
  return [...new Set(here.flatMap(s => s.place?.screen ?? []))].sort().flatMap((screen) => {
    const first = Math.min(...on(wall.sessions, screen))
    return Array.from({ length: Math.max(...on(here, screen)) - first + 1 }, (_, i): [string, number] => [String(screen), first + i])
  })
}

// What holds at every width and for every wall.
function holds(wall: Wall, seen: Seen, where: string) {
  expect(seen.cut, where).toEqual([])
  expect(seen.sideways, where).toEqual([])
  expect(seen.machines.map(m => m.name), where).toEqual(wall.machines.map(m => m.name))
  expect(inOrder(seen.machines), `${where}: machines`).toBe(true)
  for (const m of seen.machines) {
    const here = wall.sessions.filter(s => s.machine === wall.machines.find(w => w.name === m.name)!.id)
    expect(m.cards, `${where}: ${m.name}`).toBe(here.length)
    expect(inOrder(m.desks), `${where}: desktops of ${m.name}`).toBe(true)
    // Screen by screen, desktop by desktop, from left to right.
    const places = here.flatMap(s => s.place ? [`S${s.place.screen}D${s.place.desktop}${s.place.order.split(' ')[0]}`] : [])
    expect(m.desks.flatMap(d => d.cards.map(c => c.place)), where).toEqual(places.sort())
    if (!seen.heads.length) expect(m.desks.map(d => [screenOf(d), Number(/\d+$/.exec(d.label)![0])]), where).toEqual(ownDesks(wall, here))
    for (const d of m.desks) {
      expect(inOrder(d.cards), `${where}: ${m.name}, ${d.label}`).toBe(true)
      // One that is free is as high as those beside it.
      for (const other of m.desks)
        if (rows([d, other]) === 1) expect(Math.abs(d.bottom - other.bottom), `${where}: ${m.name}, ${d.label}`).toBeLessThan(1)
    }
  }
}

test.describe.configure({ timeout: 120_000 })

for (const name of Object.keys(WALLS) as WallName[])
  test(`nothing is cut and the order holds: ${name}`, async ({ browser }) => {
    const { page, wall, show, report, close } = await open(browser, name)
    try {
      for (const view of ['paper', 'grid', 'needs-me'] as const) {
        await show(view)
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 950 })
          for (const [colorScheme, font] of [['light', FONTS[0]!], ['dark', WIDE]] as const) {
            await page.emulateMedia({ colorScheme })
            await inFont(page, font)
            const where = `${name}, ${view}, ${width}, ${font}`
            const seen = await look(page)
            if (view === 'needs-me') {
              expect([seen.cut, seen.sideways], where).toEqual([[], []])
              continue
            }
            holds(wall, seen, where)
            if (view === 'paper') paperGivesWay(seen, where)
            else gridGivesWay(seen, where)
          }
        }
      }
      // Whatever the sessions say, in whatever font, and however full their machines are, each card stays
      // where it is and holds all its lines.
      for (const view of ['paper', 'grid'] as const) {
        await show(view)
        const heights: unknown[] = []
        const stand = async (doing: Look, word: string, busy: boolean) => {
          await report(doing, busy)
          await expect(page.locator('.mach button, .matrix button').filter({ hasText: word })).toHaveCount(wall.sessions.length)
          const at: Record<string, { machines: Machine[]; subs: Box[] }> = {}
          for (const font of FONTS) {
            await inFont(page, font)
            for (const width of WIDTHS) {
              await page.setViewportSize({ width, height: 950 })
              const { machines, lost, subs } = await look(page)
              expect(lost, `${name}, ${view}, ${width}, ${font}`).toEqual([])
              at[`${width}, ${font}`] = { machines, subs }
            }
            heights.push(WIDTHS.map(width => at[`${width}, ${font}`]!.machines
              .flatMap(m => m.desks.flatMap(d => d.cards.map(c => Math.round(c.bottom - c.top))))))
          }
          return at
        }
        const before = await stand(quiet, 'Done', false)
        expect(await stand(loud, 'LAMP-010-02-13', true), `${name}, ${view}`).toEqual(before)
        for (const other of heights) expect(other, `${name}, ${view}: the font`).toEqual(heights[0])
      }
    } finally {
      await close()
    }
  })

// What one can read of the line of a limit: its words as far as they are seen, and which of them are cut. hole: an
// empty place between two of them.
const readLimits = (page: Page) => page.locator('.limit .words').evaluateAll(all => all.filter(e => e.getBoundingClientRect().width > 0).map((line) => {
  // Of several sentences over each other, the last that fits covers the others.
  const fits = [...line.querySelectorAll('.fit')]
  const from = fits.findLast((e, i) => !i || e.firstElementChild!.getBoundingClientRect().top < e.getBoundingClientRect().bottom - 2) ?? line
  const text = document.createTreeWalker(from, NodeFilter.SHOW_TEXT)
  const seen: { word: string; left: number; right: number }[] = []
  const cut: string[] = []
  for (let node = text.nextNode(); node; node = text.nextNode())
    for (const { 0: word, index } of node.nodeValue!.matchAll(/\S+/g)) {
      const range = document.createRange()
      range.setStart(node, index)
      range.setEnd(node, index + word.length)
      const { left, right, top } = range.getBoundingClientRect()
      let whole = true
      let gone = right === left
      for (let up = node.parentElement!; ; up = up.parentElement!) {
        const room = up.getBoundingClientRect()
        if (getComputedStyle(up).overflowX !== 'visible') {
          gone ||= top >= room.bottom - 2 || left >= room.right
          whole &&= right <= room.right + 0.5 && left >= room.left - 0.5
        }
        if (up === line) break
      }
      if (gone) continue
      if (!whole) cut.push(word)
      seen.push({ word, left, right })
    }
  seen.sort((a, b) => a.left - b.left)
  const hole = seen.some((w, i) => i > 0 && w.left - seen[i - 1]!.right > (/^[,.]/.test(w.word) ? 1 : 8))
  return { said: seen.map(w => w.word).join(' ').replaceAll(' ,', ','), cut, hole }
}))

for (const [what, does, said] of [
  ['starts again', loud, /^(5 hours|7 days|(7 days, )?(Opus|Sonnet)) \d+%, ((starts )?again )?((\w{3} )?\d+ \w{3},? |\w{3} )?\d\d:\d\d$|^\$10,000 of \$10,000( monthly)?$/],
  ['has started again', freed, /^5 hours 1%, ((starts )?again )?\d\d:\d\d$|^7 days, not known$|^(5 hours|7 days|(7 days, )?Opus), free( again)?( since)? (\w{3} )?\d\d:\d\d$|^(7 days, )?Sonnet 100%, ((starts )?again )?(\w{3} )?\d+ \w{3},? \d\d:\d\d$/],
] as const)
  test(`the line of a limit that ${what} is a whole sentence at every width and in every font`, async ({ browser }) => {
    const { page, show, report, close } = await open(browser, 'screens')
    try {
      await report(does)
      await show('grid')
      await page.locator('.sub button').first().click() // on a phone it is open then
      const widths = Array.from({ length: 227 }, (_, i) => 340 + i * 10)
        .filter((w, i) => i % 5 === 0 || (w >= 850 && w <= 1030) || (w >= 1260 && w <= 1520))
      for (const font of FONTS) {
        await inFont(page, font)
        for (const width of widths) {
          await page.setViewportSize({ width, height: 950 })
          const lines = await readLimits(page)
          expect(lines.length).toBeGreaterThan(3)
          // An amount with a time can be cut in its middle, and the time not.
          const isWhole = (l: typeof lines[number]) => l.said.startsWith('€1,042')
            ? /\d\d:\d\d$/.test(l.said) && !l.cut.some(word => word.includes(':')) : !l.cut.length && !l.hole && said.test(l.said)
          expect(lines.filter(l => !isWhole(l)), `${width}, ${font}`).toEqual([])
        }
      }
    } finally {
      await close()
    }
  })

test('the long name of a model gives way, and how full it is and the time do not', async ({ browser }) => {
  const { page, show, report, close } = await open(browser, 'screens')
  try {
    await report((i, now) => ({ ...loud(i, now), details: { limitsAt: new Date(now).toISOString(), limits: [
      { name: '5h', window: '5h', percent: 1 },
      { name: '7d', window: '7d', model: 'Opus with a name that is longer than any card', percent: 88, resetsAt: new Date(now + 10_000 * 60_000).toISOString() },
    ] } }))
    await show('grid')
    for (const font of FONTS) for (const width of [860, 1300, 1706]) {
      await inFont(page, font)
      await page.setViewportSize({ width, height: 950 })
      const lines = (await readLimits(page)).filter(l => l.said.includes('Opus'))
      expect(lines.length).toBeGreaterThan(0)
      for (const { said, cut } of lines) {
        expect(said, `${width}, ${font}`).toMatch(/Opus .*88%, .*\d\d:\d\d$/)
        expect(cut.filter(word => /\d/.test(word)), `${width}, ${font}`).toEqual([])
      }
    }
  } finally {
    await close()
  }
})

// A browser scrolls to what it finds, also inside a box whose rest does not show.
test('a search in the page moves no line of a limit', async ({ browser }) => {
  const { page, show, report, close } = await open(browser, 'screens')
  try {
    for (const does of [loud, freed]) {
      await report(does)
      await show('grid')
      for (const width of [390, 860, 1300, 1706]) {
        await page.setViewportSize({ width, height: 950 })
        const before = await readLimits(page)
        for (const words of ['starts again', 'free again', 'Sonnet', '97%', 'of €5,000'])
          await page.evaluate((text) => {
            getSelection()!.removeAllRanges()
            // Each place where it stands, and from the last one on again.
            for (let i = 0; i < 60; i++) (window as unknown as { find: (...of: unknown[]) => boolean }).find(text, false, false, true)
          }, words)
        expect(await readLimits(page), `${width}`).toEqual(before)
      }
    }
  } finally {
    await close()
  }
})

// What becomes known of an account, and what is no longer so, moves nothing below the subscriptions.
test('the wall stands while accounts come, go, get a name, and pass an end', async ({ browser }) => {
  const { page, show, report, close } = await open(browser, 'screens')
  const names = (...more: string[]) => ['Ana', ...more]
  const BOOKSTORE = { accountId: 'c2d95e8f01b6a734', organization: 'Bookstore Ltd', plan: 'Enterprise' }
  // Each with the cards that then stand there, and whether some sessions have none.
  const all: [string, Look, string[], boolean][] = [
    ['it has limits and no name', accountsAre(now => ending(now, 900)), names('Orchard Ltd', 'Another account'), false],
    ['nothing is known of it', accountsAre(() => ({})), names('Orchard Ltd'), true],
    ['it is a new one', accountsAre(now => ending(now, 800)), names('Orchard Ltd', 'Another account'), false],
    ['it gets a name', accountsAre(now => ({ ...ending(now, 800), ...BOOKSTORE })), names('Bookstore Ltd', 'Orchard Ltd'), false],
    ['its end has passed', accountsAre(now => ending(now, -1)), names('Orchard Ltd'), true],
    ['it is one of the others', accountsAre(now => ({ ...ending(now, 300), ...ORCHARD })), names('Orchard Ltd'), false],
  ]
  const nobody: typeof all = [
    ['nothing is known of any', accountsAre(() => NOBODY, true), [], true],
    ['one has come', accountsAre(now => ending(now, 900), true), ['Another account'], false],
    ['and has gone', accountsAre(now => ending(now, -1), true), [], true],
  ]
  try {
    for (const view of ['grid', 'paper', 'needs-me'] as const) for (const steps of [all, nobody]) {
      await report(steps[0]![1])
      await show(view)
      const strip = page.getByRole('region', { name: 'Subscriptions' })
      let before: unknown
      for (const [doing, look1, cards, some] of steps) {
        await report(look1)
        await expect(strip.getByRole('button'), doing).toHaveText(cards)
        await expect(strip.getByText('account not known')).toHaveCount(some ? 1 : 0)
        const at: Record<string, unknown> = {}
        for (const font of FONTS) {
          await inFont(page, font)
          for (const width of WIDTHS) {
            await page.setViewportSize({ width, height: 950 })
            const { machines, every, list, cut } = await look(page)
            expect(cut, `${doing}, ${width}, ${font}`).toEqual([])
            at[`${width}, ${font}`] = { machines: machines.map(m => m.top), every, list: list?.top }
          }
        }
        before ??= at
        expect(at, `${view}: ${doing}`).toEqual(before)
      }
    }
  } finally {
    await close()
  }
})

test('the list by context sorts anew after a click in it, and the focus goes with its entry', async ({ browser }) => {
  const { page, wall, show, report, close } = await open(browser, 'screens')
  const filled = (of: (i: number) => number): Look => (i, now) => ({ ...quiet(i, now), details: { contextPercent: of(i) } })
  try {
    await report(filled(() => 10))
    await show('grid')
    // The switch has room for its words from the start.
    const choice = page.getByRole('group', { name: 'List' })
    const room = async (name: string) => {
      await expect(choice.getByRole('button', { name, exact: true })).toBeVisible()
      const at: unknown[] = []
      for (const font of FONTS) for (const width of WIDTHS) {
        await inFont(page, font)
        await page.setViewportSize({ width, height: 950 })
        expect((await look(page)).cut, `${width}, ${font}`).toEqual([])
        for (const part of [choice, choice.getByRole('button').last()])
          at.push(Object.values((await part.boundingBox())!).map(Math.round))
      }
      return at
    }
    const before = await room('Context')
    await report(filled(i => 90 - i))
    expect(await room('Context, 11 nearly full')).toEqual(before)
    await choice.getByRole('button', { name: 'Context' }).click()
    const entries = page.getByRole('region', { name: 'Context' }).getByRole('button')
    await expect(entries.first()).toContainText('90%')
    await entries.first().click()
    await page.keyboard.press('Escape')
    await page.mouse.move(0, 0)
    await report(filled(i => 10 + i))
    await expect(entries.first()).toContainText('10%') // it holds
    await expect(entries.first()).toBeFocused()
    await expect(entries.last()).toContainText('10%', { timeout: 8000 })
    await expect(entries.last()).toBeFocused()
    await expect(entries.first()).toContainText(`${9 + wall.sessions.length}%`)
  } finally {
    await close()
  }
})

test('the warning that Claude compacts too early moves nothing when it comes or goes, and is never cut', async ({ browser }) => {
  const { page, show, report, ask, close } = await open(browser, 'screens')
  // unsized: of every sixth session nothing is known but its folder, and of another its size is not.
  const compacts = (early: (i: number) => boolean, unsized = false): Look => (i, now) => ({
    ...quietInProject(i, now), details: {
      ...(!(unsized && i % 6 === 2) && { contextPercent: 97, contextWindow: 1_000_000, tokensIn: 388_000, model: 'Opus 5.6', effort: 'high' }),
      ...(!(unsized && i % 3 === 2) && { compactAt: early(i) ? 400_000 : 1_000_000 }),
      ...(i % 5 === 0 && NOBODY), // so that the line at the head is as full as can be
    },
  })
  try {
    for (const view of ['grid', 'paper', 'needs-me', 'project', 'team'] as const) {
      await report(compacts(() => false))
      await show(view)
      const stand = async (some: boolean, unknown = some) => {
        const warning = page.getByRole('button', { name: /compacts? early$/ })
        await expect(warning).toHaveCount(some ? 1 : 0)
        await expect(page.getByRole('button', { name: /size of compaction not known$/ })).toHaveCount(unknown ? 1 : 0)
        const at: Record<string, unknown> = {}
        for (const font of FONTS) {
          await inFont(page, font)
          for (const width of WIDTHS) {
            await page.setViewportSize({ width, height: 950 })
            const { machines, every, list, subs, cut, lost, sideways } = await look(page)
            const where = `${view}, ${width}, ${font}`
            expect([lost, sideways, cut.filter(text => /warns|subhead/.test(text))], where).toEqual([[], [], []])
            at[where] = { machines: machines.map(m => m.top), every, list: list?.top, subs }
            // Each card that has it shows the size in full, and what stands beside it in full or not at all.
            const marks = await page.locator('.card.early').evaluateAll(cards => cards.map((card) => {
              const box = (e: Element) => e.getBoundingClientRect()
              const [foot, mark] = [card.querySelector('.foot')!, card.querySelector('.warns')!]
              const [percent, track] = [card.querySelector('.fill > :last-child')!, card.querySelector('.track')!]
              const shown = (e: Element) => box(e).top < box(foot).bottom
              if (shown(track) && !shown(percent)) return false // a bar says nothing without its number
              return box(mark).left >= box(foot).left - 0.5 && box(mark).right <= box(foot).right + 0.5 && box(mark).width > 30
                && (!shown(percent) || (box(percent).left >= box(foot).left - 0.5 && box(percent).right <= box(mark).left + 0.5))
            }))
            expect(marks.filter(whole => !whole), where).toEqual([])
            expect(marks.length > 0, where).toBe(some && view !== 'needs-me')
            // And what is not known is said in full, or not at all.
            const known = await page.locator('.card.unsized .foot').evaluateAll(feet => feet.map((foot) => {
              const [own, words] = [foot.getBoundingClientRect(), foot.lastElementChild!.getBoundingClientRect()]
              return words.top >= own.bottom ? 'not' : words.right <= own.right + 0.5 && words.left >= own.left - 0.5 ? 'full' : 'cut'
            }))
            expect(known, where).not.toContain('cut')
            const head = await page.locator('.subhead button.slot').evaluateAll(all => all.map(e => e.scrollWidth > e.clientWidth))
            if (font === 'system-ui') expect(head, where).toEqual(unknown ? [false] : []) // in a wide font the title has it
            if (unknown && view !== 'needs-me' && width === 2560) expect(known, where).toContain('full')
          }
        }
        return at
      }
      const before = await stand(false)
      await report(compacts(i => i % 3 === 1, true))
      expect(await stand(true), view).toEqual(before)
      await report(compacts(() => false))
      expect(await stand(false), view).toEqual(before)
      // Where somebody has said which size they want, what is not known has the place of the warning.
      await ask('put', '/me', { compactBelow: 1_000_000 })
      await show(view)
      await report(compacts(() => false, true))
      expect(await stand(false, true), view).toEqual(before)
      await page.setViewportSize({ width: 1706, height: 950 })
      const [line, unknown] = await Promise.all([page.locator('.subhead'), page.locator('.subhead .wanted')].map(e => e.boundingBox()))
      expect(unknown!.x + unknown!.width, view).toBeCloseTo(line!.x + line!.width, 0)
      await ask('put', '/me', { compactBelow: null })
    }
  } finally {
    await close()
  }
})

test('the warning leads to the list by context, also where that is far below', async ({ browser }) => {
  const { page, show, report, close } = await open(browser, 'screens')
  try {
    await report((i, now) => ({ ...quiet(i, now), details: { contextPercent: 90 - i, contextWindow: 1_000_000, compactAt: i === 9 ? 400_000 : 1_000_000 } }))
    await page.setViewportSize({ width: 390, height: 700 })
    await show('paper')
    await page.getByRole('button', { name: '1 session compacts early' }).click()
    const first = page.getByRole('region', { name: 'Context' }).getByRole('button').first()
    await expect(first).toBeFocused()
    await expect(first).toBeInViewport({ ratio: 1 })
    await expect(first).toContainText('Claude compacts near 400k, and others of yours near 1M')
    await expect(page).toHaveTitle(/^\u26A0\uFE0E 1 · Watchbill$/)
  } finally {
    await close()
  }
})

test('in the list by context each entry has the same height, and no question or warning is cut', async ({ browser }) => {
  const { page, show, report, close } = await open(browser, 'screens')
  const more = { contextWindow: 1_000_000, tokensIn: 384_500, model: 'Opus 5.6 with a long context', effort: 'medium' }
  const kinds = [{ ...more, compactAt: 400_000 }, { ...more, autoCompact: false }, { ...more, compactAt: 1_000_000, autoCompact: true }, {}]
  try {
    await report((i, now) => ({ ...quiet(i, now), details: { contextPercent: i % 2 ? 90 : 40, ...kinds[(i >> 1) % 4] } }))
    await show('grid')
    await page.getByRole('group', { name: 'List' }).getByRole('button', { name: /^Context/ }).click()
    const list = page.getByRole('region', { name: 'Context' })
    await expect(list.getByText('Compact it soon: Claude does not do it by itself here.').first()).toBeVisible()
    await expect(list.getByText('Claude compacts near 400k, and others of yours near 1M').first()).toBeVisible()
    await expect(list.getByText('Claude compacts near 1M').first()).toBeVisible()
    for (const view of ['grid', 'needs-me'] as const) {
      await show(view)
      await expect(list.getByRole('button').first()).toBeVisible()
      for (const font of FONTS) for (const width of WIDTHS) {
        await inFont(page, font)
        await page.setViewportSize({ width, height: 950 })
        const seen = await list.getByRole('button').evaluateAll(all => all.map((entry) => {
          const question = entry.querySelector('strong')
          const [own, room] = [question?.getBoundingClientRect(), entry.querySelector('.says')!.getBoundingClientRect()]
          return {
            height: Math.round(entry.getBoundingClientRect().height),
            cut: own !== undefined && (own.bottom > room.bottom + 1 || question!.scrollWidth > question!.clientWidth + 1
              || question!.scrollHeight > question!.clientHeight + 2),
          }
        }))
        expect(new Set(seen.map(e => e.height)).size, `${view}, ${width}, ${font}`).toBe(1)
        // In the widest font it can take three lines. The title has it.
        if (font !== 'monospace') expect(seen.filter(e => e.cut), `${view}, ${width}, ${font}`).toEqual([])
      }
    }
  } finally {
    await close()
  }
})

// First the machines go below each other, then the desktops of a screen, and the sessions last.
function paperGivesWay({ machines }: Seen, where: string) {
  for (const m of machines) {
    const alone = machines.every(other => other === m || other.top >= m.bottom || other.bottom <= m.top)
    for (const desks of byScreen(m)) {
      expect(rows(desks) === 1 || alone, `${where}: ${m.name}`).toBe(true)
      for (const d of desks) {
        const below = desks.every(other => other === d || rows([d, other]) === 2)
        const most = Math.ceil(d.cards.length / 4) // four side by side, and no more
        expect(rows(d.cards) === most || (alone && below), `${where}: ${m.name}, ${d.label}`).toBe(true)
        for (const c of d.cards) expect(c.right - c.left, where).toBeGreaterThanOrEqual(9 * REM - 0.1)
      }
    }
  }
}

// Columns over all machines with their heads, or screens below each other with labels.
function gridGivesWay({ machines, heads, labels, list }: Seen, where: string) {
  const all = machines.flatMap(m => m.desks)
  for (const m of machines) {
    const beside = m.desks.every(d => d.left >= m.load.right)
    expect(beside || m.desks.every(d => d.top >= m.load.bottom), `${where}: load of ${m.name}`).toBe(true)
  }
  for (const d of all) for (const c of d.cards) expect(c.right - c.left, where).toBeGreaterThanOrEqual(6.3 * REM - 0.1)
  if (heads.length) {
    expect(labels, where).toBe(0)
    for (const m of machines) expect(rows(m.desks), where).toBeLessThanOrEqual(1)
    for (const d of all) {
      const screen = heads.find(h => h.text === `Screen ${screenOf(d)}`)
      const head = heads.find(h => h.text === `Desktop ${/\d+$/.exec(d.label)![0]}` && Math.abs(h.left - d.left) < 1)
      expect(head && Math.abs(head.right - d.right) < 1, `${where}: ${d.label}`).toBe(true)
      if (screen) expect(screen.left - 1 <= d.left && d.right <= screen.right + 1, `${where}: ${d.label}`).toBe(true)
    }
  } else {
    expect(labels, where).toBe(all.length)
    for (const m of machines)
      for (const [i, desks] of byScreen(m).entries())
        for (const d of byScreen(m).slice(0, i).flat())
          expect(d.bottom <= Math.min(...desks.map(other => other.top)), `${where}: the screens of ${m.name}`).toBe(true)
  }
  const right = Math.max(...machines.map(m => m.right))
  expect(list!.left >= right || list!.top >= Math.max(...machines.map(m => m.bottom)), `${where}: the list`).toBe(true)
}

test('at which widths the wall of two screens gives way', async ({ browser }) => {
  const { page, show, close } = await open(browser, 'screens')
  try {
    const paper: Record<number, unknown> = {}
    await show('paper')
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 950 })
      const { machines } = await look(page)
      const desks = machines.flatMap(byScreen)
      paper[width] = [rows(machines), Math.max(...desks.map(rows)), Math.max(...desks.flat().map(d => rows(d.cards)))]
    }
    // Rows of machines, of desktops in a screen, and of sessions on a desktop.
    expect(paper).toEqual({
      2560: [1, 1, 1], 1706: [2, 1, 1], 1400: [2, 1, 1], 1100: [3, 1, 1], 800: [3, 2, 1], 390: [3, 2, 2],
    })
    const grid: Record<number, unknown> = {}
    await show('grid')
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 950 })
      const { machines, heads, list } = await look(page)
      const { load, desks, right } = machines.at(-1)!
      grid[width] = [heads.length > 0, rows(desks), desks[0]!.left > load.right, list!.left > right]
    }
    // Columns over all machines, rows of desktops, the load beside them, and the list at the right.
    expect(grid).toEqual({
      2560: [true, 1, true, true], 1706: [false, 2, true, true], 1400: [false, 2, true, true],
      1100: [false, 2, true, false], 800: [false, 3, true, false], 390: [false, 4, false, false],
    })
  } finally {
    await close()
  }
})

// Where the list or a load goes out of the way, there is suddenly more room.
for (const name of ['pair', 'uneven', 'screens', 'four'] as const)
  test(`a narrower window never brings back what has gone: ${name}`, async ({ browser }) => {
    const { page, show, close } = await open(browser, name)
    try {
      await show('grid')
      let before = { heads: true, width: Infinity, list: true }
      for (let width = 2600; width >= 330; width -= name === 'four' ? 30 : 10) {
        await page.setViewportSize({ width, height: 950 })
        const now = await page.evaluate(() => {
          const box = (what: string) => document.querySelector(what)!.getBoundingClientRect()
          return { heads: box('.heads .line').height > 1, width: box('main').width, list: box('.side').left > box('.matrix').right }
        })
        expect(now.width, `${width}`).toBeLessThan(before.width)
        expect([now.heads && !before.heads, now.list && !before.list], `${width}`).toEqual([false, false])
        before = now
      }
      expect(before).toMatchObject({ heads: false, list: false })
    } finally {
      await close()
    }
  })

// Where something fits to the pixel, its parts, each rounded, could be wider than the whole.
for (const [name, fits, rowsBefore] of [
  ['exact', (seen: Seen) => seen.list!.left > seen.machines[0]!.right, 1],
  ['eight', (seen: Seen) => rows(byScreen(seen.machines[2]!)[0]!) === 1, 2],
] as const)
  test(`no row breaks at one width alone: ${name}`, async ({ browser }) => {
    const { page, show, close } = await open(browser, name)
    try {
      await show('grid')
      const at = async (width: number) => {
        await page.setViewportSize({ width, height: 950 })
        return look(page)
      }
      const most = (seen: Seen) => Math.max(...seen.machines.flatMap(byScreen).map(rows))
      let [before, from] = [700, 1706]
      while (from - before > 1) {
        const middle = Math.floor((before + from) / 2)
        if (fits(await at(middle))) from = middle
        else before = middle
      }
      expect([most(await at(before)), most(await at(from)), most(await at(from + 1))], `${from}`).toEqual([rowsBefore, 1, 1])
    } finally {
      await close()
    }
  })

test('no text moves a card by project and by team either', async ({ browser }) => {
  const { page, wall, show, report, close } = await open(browser, 'screens')
  try {
    for (const view of ['project', 'team'] as const) {
      await report(quietInProject)
      await show(view)
      const stand = async (word: string) => {
        await expect(page.locator('.card').filter({ hasText: word })).toHaveCount(wall.sessions.length)
        const at: Record<string, Box[]> = {}
        for (const font of FONTS) {
          await inFont(page, font)
          for (const width of [320, ...WIDTHS]) {
            await page.setViewportSize({ width, height: 950 })
            const { every, lost, sideways, cut } = await look(page)
            expect([lost, sideways], `${view}, ${width}, ${font}`).toEqual([[], []])
            expect(cut.filter(text => /^(s card|st )/.test(text)), `${view}, ${width}, ${font}`).toEqual([])
            at[`${width}, ${font}`] = every
          }
        }
        return at
      }
      const before = await stand('LAMP-1')
      await report(loudInPlace)
      expect(await stand('LAMP-010-02-13'), view).toEqual(before)
    }
  } finally {
    await close()
  }
})
