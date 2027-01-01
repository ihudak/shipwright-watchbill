// The wall at every width of a window. It stands for a real desk: a person looks at it and knows where to
// go, so the order has to hold, and nothing may be cut or hidden.
import { type Browser, expect, type Page, test } from '@playwright/test'
import type { Wall } from '../server/wall.ts'
import { serve } from './server.ts'
import { loud, type Look, quiet, type WallName, WALLS } from './walls.ts'

const WIDTHS = [390, 800, 1100, 1400, 1706, 2560]
const REM = 16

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
    page, wall, report, close: async () => { await page.close(); await served.stop() },
    show: async (view: 'grid' | 'paper' | 'needs-me') => {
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
  const seen = (e: Element) => [e, e.closest('.heads .line') ?? e].every(one => one.getBoundingClientRect().height > 1)

  // Whatever holds something on the wall, and every text that is never shortened.
  const whole = '.mach, .host, .body, .place, .desk, .flat, button, .mini, .loads, h2, .top, .when, .top > .slot'
  const texts = '.load > *, .verdict span, .dl, .ch, .host > .slot, h2'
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
    sideways: [document.scrollingElement!, ...all(document.body, '*')]
      .filter(e => e === document.scrollingElement ? e.scrollWidth > innerWidth
        : /auto|scroll/.test(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth).map(e => e.className || e.tagName),
    heads: all(main, '.ch').filter(seen).map(e => ({ ...box(e), text: e.textContent! })),
    labels: all(main, '.place .dl').filter(seen).length,
    list: list && box(list),
    // A machine that is one row, and in the grid its load and its desktops side by side.
    machines: all(main, '.mach, section.row').map((m): Machine => ({
      ...box(m), name: m.getAttribute('aria-label')!, load: box(m.querySelector('.host')!), cards: all(m, 'button').length,
      desks: all(m, '.place[role=group]').map(d => ({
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
          const where = `${name}, ${view}, ${width}`
          await page.setViewportSize({ width, height: 950 })
          for (const colorScheme of ['light', 'dark'] as const) {
            await page.emulateMedia({ colorScheme })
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
      if (name === 'screens') return
      // Whatever the sessions do, and however full their machines are, each card stays where it is.
      for (const view of ['paper', 'grid'] as const) {
        await show(view)
        const stand = async (doing: Look, word: string, busy: boolean) => {
          await report(doing, busy)
          await expect(page.locator('.mach button, .matrix button').filter({ hasText: word })).toHaveCount(wall.sessions.length)
          const at: Record<number, unknown> = {}
          for (const width of WIDTHS) {
            await page.setViewportSize({ width, height: 950 })
            at[width] = (await look(page)).machines
          }
          return at
        }
        const before = await stand(quiet, 'Done', false)
        expect(await stand(loud, 'LAMP-010-021', true), `${name}, ${view}`).toEqual(before)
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
