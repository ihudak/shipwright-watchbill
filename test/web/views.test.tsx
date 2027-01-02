// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { type UserEvent, userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Command, Details } from '../../contract/report.ts'
import type { View } from '../../server/people.ts'
import type { Wall, WallMachine, WallSession } from '../../server/wall.ts'
import type { Me } from '../../web/api.ts'
import { App } from '../../web/App.tsx'
import { page } from '../../web/fresh.ts'
import { Stream, textOf } from './helpers.ts'

const NOW = '2026-12-31T12:00:00.000Z'
const before = (minutes: number) => new Date(Date.parse(NOW) - minutes * 60_000).toISOString()

const marko = { id: 'marko', name: 'Marko' } // the viewer
const ana = { id: 'ana', name: 'Ana' }

const machine = (name: string, more: Partial<WallMachine> = {}): WallMachine => ({
  id: `m-${name}`, name, os: 'Linux', arch: 'x86_64', cores: 24, memoryBytes: 64 * 2 ** 30,
  load: { cpu: 58, memory: 71, disk: 62, seenFrom: 'host' }, loadAt: NOW, loadOf: { cores: 24, memoryBytes: 64 * 2 ** 30 },
  verdict: { level: 'good', text: 'Room for 2 more' }, signal: 'live', lastSeen: NOW, ...more,
})
const session = (id: string, on: string | undefined, more: Partial<WallSession> = {}): WallSession => ({
  id, person: marko, mine: true, state: 'working', since: before(5), startedAt: before(60), lastSeen: NOW,
  summary: `summary of ${id}`, ...(on && { machine: `m-${on}` }), canDismiss: false, ...more,
})
const at = (screen: number, desktop: number, order: string) => ({ place: { screen, desktop, order } })
const on = (project: string, key: string, name: string, more: Partial<Command> = {}) =>
  ({ project, epic: { key }, command: { name, works: true, startedAt: before(50), ...more } })

// Places on all of workstation, on some of macbook, on none of mini. Nothing is heard of homeserver.
const wall = (): Wall => ({
  now: NOW,
  machines: [
    machine('homeserver', {
      signal: 'silent', verdict: { level: 'unknown', text: 'No signal' }, loadAt: before(130), lastSeen: before(130),
    }),
    machine('macbook', {
      load: { cpu: 91.4, memory: 94, disk: 81, seenFrom: 'host' },
      verdict: { level: 'crit', text: 'Overloaded: move something' },
    }),
    machine('mini'),
    machine('workstation'),
  ],
  sessions: [
    session('w-two', 'workstation', { ...at(1, 1, 'P10 later'), ...on('orchard', 'ORCH-010-03', 'fix') }),
    session('w-one', 'workstation', {
      ...at(1, 1, 'P2 first'), ...on('lantern', 'LAMP-4-05', 'design'), state: 'needs-you', since: before(12),
      reason: 'Asks which of two interfaces to keep',
    }),
    session('w-three', 'workstation', { ...at(1, 3, 'alone'), state: 'done', since: before(31) }),
    session('b-one', 'macbook', {
      ...at(1, 1, 'P1'), ...on('orchard', 'ORCH-020-03', 'design'), state: 'stopped', since: before(37),
      reason: 'Usage limit until 21:00',
    }),
    session('b-loose', 'macbook', { state: 'done', since: before(75), details: { folder: '/home/marko/dev/notes' } }),
    session('i-late', 'mini', { startedAt: before(10) }),
    session('i-early', 'mini', { startedAt: before(20) }),
    session('h-grey', 'homeserver', { state: 'no-signal', since: before(130), canDismiss: true }),
    session('colleague', undefined, {
      ...on('orchard', 'ORCH-010-03', 'design'), person: ana, mine: false, summary: 'Comparing two interfaces',
    }),
  ],
  projects: [
    { id: 'lantern', name: 'Lantern', servers: ['https://home.example.com:8443'] },
    { id: 'orchard', name: 'Orchard', servers: ['https://watch.example.com', 'https://home.example.com:8443'] },
  ],
})

// Stands in for the server. down: it does not answer.
const server = {
  wall: wall(), me: {} as Me, status: 200, down: false, asked: [] as string[],
  unseen: [] as string[], // of these, the ones that say that nobody looks at the page
  version: undefined as string | undefined,
  answer(method: string, path: string, body: unknown): [number, unknown] {
    if (path === '/me' && method === 'PUT') this.me = { ...this.me, ...body as Partial<Me> }
    if (path === '/me') return [200, this.me]
    if (path === '/wall') return [200, this.wall]
    if (path === '/start') return [200, { setup: location.pathname === '/setup', google: false, microsoft: false }]
    if (path === '/keys') return [200, []]
    return [200, { ok: true }]
  },
}
const asked = (what: string) => server.asked.filter(line => line === what).length
const walls = () => asked('GET /wall')

let user: UserEvent
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  Object.assign(server, {
    wall: wall(), status: 200, down: false, asked: [], unseen: [], version: undefined,
    me: {
      id: 'marko', email: 'marko@example.com', name: 'Marko', picture: null, gitName: null, admin: false,
      view: 'grid', list: 'next', compactBelow: null, team: true, ways: ['password'],
    },
  })
  Stream.all = []
  vi.stubGlobal('EventSource', Stream)
  vi.stubGlobal('fetch', async (url: string, { method = 'GET', body, headers }: { method?: string; body?: string; headers?: Record<string, string> } = {}) => {
    const path = url.replace('/api/v1', '')
    server.asked.push(`${method} ${path}${body ? ` ${body}` : ''}`)
    if (headers?.['x-watchbill-unseen']) server.unseen.push(path)
    if (server.down) throw new TypeError('Failed to fetch')
    if (server.status !== 200) return Response.json({ error: 'No' }, { status: server.status })
    const [status, answer] = server.answer(method, path, body && JSON.parse(body))
    return Response.json(answer, { status, headers: server.version ? { 'x-watchbill-version': server.version } : {} })
  })
  history.replaceState(null, '', '/')
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// Opens the page with this view, and waits for the wall.
async function show(view: View = 'grid') {
  server.me.view = view
  render(<App />)
  await waitFor(() => expect(walls()).toBe(1))
  await screen.findByRole('main')
  await pass(0)
}
// The stream as it is while the server is well: a beat every 25 seconds.
async function beating(ms: number) {
  for (let left = ms; left > 0; left -= 25_000) {
    await pass(Math.min(left, 25_000))
    if (left >= 25_000) await Stream.last.tell('beat')
  }
}
// The page is hidden or shown, as the browser tells it.
async function shown(state: DocumentVisibilityState) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await pass(0)
}
const region = (name: string) => screen.getByRole('region', { name })
const tiles = (where: HTMLElement) =>
  within(where).getAllByRole('button').map(b => /summary of ([\w-]+)/.exec(textOf(b))![1])
const tile = (text: RegExp, where = screen.getByRole('main')) =>
  within(where).getAllByRole('button', { name: text })[0]!

describe('grid and list', () => {
  test("a machine's verdict and percentages, and its sessions in the order of the place", async () => {
    await show()
    const macbook = region('macbook')
    expect(textOf(macbook)).toContain('Overloaded: move something')
    for (const part of ['CPU 91%', 'Memory 94%', 'Disk 81%']) expect(textOf(macbook)).toContain(part)
    expect(tiles(region('workstation'))).toEqual(['w-one', 'w-two', 'w-three'])
    expect(tiles(within(region('workstation')).getByRole('group', { name: 'Desktop 1' }))).toEqual(['w-one', 'w-two'])
  })

  test.each<View>(['grid', 'paper', 'needs-me'])('%s: how much of a machine is free, as an amount', async (view) => {
    const [GB, TB] = [2 ** 30, 2 ** 40]
    Object.assign(server.wall.machines[3]!, {
      load: { cpu: 9, memory: 22, disk: 12, seenFrom: 'host' }, loadOf: { cores: 24, memoryBytes: 64 * GB, diskBytes: 1.8 * TB },
    })
    Object.assign(server.wall.machines[2]!, { loadOf: { cores: 1, memoryBytes: 64 * GB } })
    await show(view)
    expect(textOf(region('workstation'))).toContain('CPU 9% 24 cores Memory 22% 50 of 64 GB free Disk 12% 1.6 of 1.8 TB free')
    // Without the size of the disk, its percentage stands there alone.
    expect(textOf(region('mini'))).toMatch(/CPU 58% 1 core Memory 71% 19 of 64 GB free Disk 62%( [^\d]|$)/)
  })

  test.each<View>(['grid', 'paper', 'needs-me'])("%s: a load is a part of its own reporter's sizes, and not of the machine's", async (view) => {
    const loadOf = { cores: 4, memoryBytes: 8 * 2 ** 30 }
    Object.assign(server.wall.machines[1]!, { load: { cpu: 9, memory: 50, disk: 12, seenFrom: 'vm' }, loadOf })
    await show(view)
    expect(textOf(region('macbook'))).toMatch(/CPU 9% 4 cores Memory 50% 4 of 8 GB free Disk 12% Seen from inside Docker/)
  })

  test('sizes that are not known are not said', async () => {
    server.wall.machines[3]!.loadOf = { cores: 0, memoryBytes: 0, diskBytes: 0 }
    await show()
    expect(textOf(region('workstation'))).toContain('CPU 58% Memory 71% Disk 62% ')
    expect(textOf(region('workstation'))).not.toMatch(/free (Memory|Disk)|GB|cores/)
  })

  test('all with a place: desktops. Some: also a row not placed. None: neither', async () => {
    await show()
    const groups = (name: string) => within(region(name)).queryAllByRole('group').map(g => g.getAttribute('aria-label'))
    expect(groups('workstation')).toEqual(['Desktop 1', 'Desktop 2', 'Desktop 3'])
    expect(groups('macbook')).toEqual(['Desktop 1', 'Desktop 2', 'Desktop 3', 'Not placed'])
    expect(tiles(within(region('macbook')).getByRole('group', { name: 'Not placed' }))).toEqual(['b-loose'])
    expect(groups('mini')).toEqual(['Not placed'])
    expect(tiles(region('mini'))).toEqual(['i-early', 'i-late'])
    expect(textOf(within(region('workstation')).getByRole('group', { name: 'Desktop 2' }))).toContain('free')
  })

  // The grid shares its columns, so it keeps the place of a screen that a machine does not use, and of a
  // desktop after its last one. Once the columns are broken up, those marked here go.
  test.each<[View, string[]]>([
    ['grid', ['empty, spare', 'empty, spare', 'empty, spare', 'free', 'full', 'free, spare']], ['paper', ['free', 'full']],
  ])('%s: a machine shows its own desktops, up to the last one that it uses', async (view, expected) => {
    server.wall.sessions[0]!.place = { screen: 2, desktop: 1, order: '' } // workstation uses both screens
    server.wall.sessions.push(session('b-two', 'macbook', at(2, 3, ''))) // and so does macbook
    server.wall.machines.push(machine('spare'))
    server.wall.sessions.push(session('s-one', 'spare', at(2, 2, ''))) // this one the second alone
    await show(view)
    // What stands in each desktop's cell, and whether it has a frame. Both screens have the desktops 1 to 3.
    const cells = [...region('spare').querySelectorAll('.place')]
    expect(cells.map(c => (/free$/.test(c.textContent) ? 'free' : c.textContent ? 'full' : 'empty')
      + (c.classList.contains('spare') ? ', spare' : ''))).toEqual(expected)
    for (const cell of cells) if (!cell.textContent) expect(cell.childElementCount + cell.attributes.length).toBe(2) // class and style
  })

  test('under desktop headings, a machine without places says so too', async () => {
    await show()
    const loose = (name: string) => within(region(name)).queryByRole('group', { name: 'Not placed' })
    expect(textOf(loose('mini')!)).toContain('not placed')
    expect(textOf(loose('homeserver')!)).toContain('not placed')
    cleanup()
    for (const s of server.wall.sessions) delete s.place
    server.asked = []
    await show()
    expect(screen.queryByText(/not placed/i)).toBeNull()
  })

  test.each<View>(['grid', 'paper', 'needs-me'])('%s: a load seen from a virtual machine says so', async (view) => {
    server.wall.machines[2]!.load!.seenFrom = 'vm'
    await show(view)
    const said = 'Seen from inside Docker, not the whole machine'
    expect(textOf(region('mini'))).toContain(`Disk 62% ${said}`)
    expect(textOf(region('workstation'))).not.toContain(said)
  })

  test('where no session has a place, the headings of the desktops go too', async () => {
    for (const s of server.wall.sessions) delete s.place
    await show()
    expect(screen.queryByText(/desktop/i)).toBeNull()
    expect(tiles(region('workstation'))).toHaveLength(3)
  })

  test('with more than one screen, each has its heading', async () => {
    const heads = () => [...screen.getByRole('main').querySelectorAll('.ch')].map(e => e.textContent)
    await show()
    expect(heads()).toEqual(['Desktop 1', 'Desktop 2', 'Desktop 3'])
    expect(screen.queryByText(/screen/i)).toBeNull()
    cleanup()
    server.wall.sessions[2]!.place = { screen: 2, desktop: 1, order: '' }
    server.asked = []
    await show()
    expect(heads()).toEqual(['Screen 1', 'Screen 2', 'Desktop 1', 'Desktop 1'])
    const other = within(region('workstation')).getByRole('group', { name: 'Screen 2, desktop 1' })
    expect(tiles(other)).toEqual(['w-three'])
  })

  // Where the desktops do not fit beside each other, the heads over the columns go, and these come.
  test('each desktop has a label of its own too, for the eye alone', async () => {
    server.wall.sessions[2]!.place = { screen: 2, desktop: 1, order: '' }
    await show()
    const labels = [...region('workstation').querySelectorAll('.dl')]
    expect(labels.map(l => [l.textContent, l.getAttribute('aria-hidden')]))
      .toEqual([['Screen 1, desktop 1', 'true'], ['Screen 2, desktop 1', 'true']])
    expect(screen.getByRole('main').querySelector('.heads')!.getAttribute('aria-hidden')).toBe('true')
  })

  test('a tile says the time, the part, the Epic, the command and the summary', async () => {
    await show()
    const grid = region('workstation')
    expect(textOf(tile(/w-one/, grid))).toMatch(/^! Needs you 12m P2 LAMP-4-05 design Asks which of two interfaces to keep summary of w-one$/)
    expect(textOf(tile(/w-three/, grid))).toMatch(/^✓ Done 31m No project summary of w-three$/)
  })

  test('go here next: where to go, and the folder', async () => {
    await show()
    const next = region('Go here next')
    expect(tiles(next)).toEqual(['w-one', 'b-one', 'b-loose', 'w-three'])
    expect(textOf(tile(/w-one/, next))).toContain('workstation S1D1P2')
    expect(textOf(tile(/w-one/, next))).toContain('Needs you 12 min')
    expect(textOf(tile(/w-one/, next))).toContain('design Asks which of two interfaces to keep summary of w-one !')
    expect(textOf(tile(/b-loose/, next))).toContain('macbook No project ~/dev/notes')
    expect(textOf(tile(/b-loose/, next))).toContain('Done 1 h')
  })

  test('nobody waits: the list says so', async () => {
    for (const s of server.wall.sessions) s.state = 'working'
    await show()
    expect(textOf(region('Go here next'))).toContain('No session waits for you.')
  })

  test('a silent machine shows its last load faded, with its age, and a grey session never its old state', async () => {
    await show()
    const row = region('homeserver')
    expect(textOf(row)).toContain('No signal')
    expect(textOf(row)).toContain('CPU 58%')
    expect(textOf(row)).toContain('Load as it was 2 h ago')
    expect(row.querySelector('.loads.old')).not.toBeNull()
    expect(region('macbook').querySelector('.loads.old')).toBeNull()
    expect(textOf(region('macbook'))).not.toContain('Load as')
    expect(textOf(tile(/h-grey/, row))).toMatch(/^\? No signal 2h/)
  })

  test('a machine without sessions, and one without a load', async () => {
    server.wall.machines.push(machine('spare', {
      load: undefined, loadAt: undefined, signal: 'no-sessions', verdict: { level: 'unknown', text: 'No sessions' },
    }))
    await show()
    expect(textOf(region('spare'))).toContain('No sessions')
    expect(textOf(region('spare'))).not.toContain('CPU')
  })

  test.each<View>(['grid', 'paper'])('%s: own sessions of no known machine are shown too', async (view) => {
    server.wall.sessions.push(session('nowhere', undefined, on('orchard', 'ORCH-1', 'fix')))
    await show(view)
    expect(tiles(region('Machine not known'))).toEqual(['nowhere'])
  })
})

test.each<[View]>([['grid'], ['paper'], ['needs-me'], ['project'], ['team']])(
  'each state has its sign and its word in the view %s', async (view) => {
    for (const s of server.wall.sessions) s.project ??= 'lantern' // so that the team sees them too
    await show(view)
    for (const [id, sign] of [
      ['w-one', '! Needs you'], ['b-one', '× Stopped'], ['b-loose', '✓ Done'], ['w-two', '▸ Working'],
      ['h-grey', '? No signal'],
    ] as const) expect(textOf(tile(new RegExp(`summary of ${id}`)))).toContain(sign)
  })

describe('what a session is about', () => {
  // The first is without a summary, the second without a title too, the third without anything.
  const nameless = () => Object.assign(server.wall, {
    sessions: [
      session('one', 'mini', { ...on('orchard', 'ORCH-1', 'fix'), summary: '', details: { title: 'Made up by Claude', folder: '/home/marko/a' } }),
      session('two', 'mini', { ...on('orchard', 'ORCH-2', 'fix'), summary: ' ', details: { folder: '/home/marko/dev/notes/' } }),
      session('three', 'mini', { ...on('orchard', 'ORCH-3', 'fix'), summary: '' }),
      session('four', 'mini', {
        ...on('orchard', 'ORCH-4', 'fix'), summary: '', state: 'stopped', reason: 'Usage limit', details: { title: 'Another title' } }),
      session('theirs', undefined, { ...on('orchard', 'ORCH-5', 'fix'), person: ana, mine: false, summary: '' }),
    ],
  })

  test.each<View>(['grid', 'paper', 'needs-me', 'project'])(
    "%s: of one's own, the folder, and the summary, else Claude's title", async (view) => {
      nameless()
      await show(view)
      const said = (key: RegExp) => textOf(tile(key)).replace(/ Orchard$/, '') // some views end with the project
      expect(said(/ORCH-1/)).toMatch(/fix,? ~\/a,? Made up by Claude$/)
      expect(said(/ORCH-2/)).toMatch(/fix,? ~\/dev\/notes\/$/) // the folder once, and no second time as the text
      expect(said(/ORCH-3/)).toMatch(/fix$/)
      expect(said(/ORCH-4/)).toMatch(/fix,? Usage limit,? Another title/)
      expect(tile(/ORCH-4/).title).toMatch(/\nUsage limit\nAnother title(\nOrchard)?$/)
    })

  // The reporter knows no time zone but its own, and in a container that is not the person's.
  describe('a usage limit', () => {
    afterEach(() => vi.unstubAllEnvs())
    type Limits = NonNullable<Details['limits']>
    const full = (resetsAt?: string, window: '5h' | '7d' = '5h', model?: string) =>
      ({ name: 'its name', window, percent: 100, ...(model && { model }), ...(resetsAt && { resetsAt }) })
    test.each<[string, string, Limits | undefined, string]>([
      ['the time where the reader is', 'Usage limit', [{ name: '7 d', window: '7d', percent: 63, resetsAt: before(-9000) }, full(before(-540))], 'Usage limit until 22:00'],
      ['the later of two', 'Usage limit', [full(before(-540)), full('2027-01-04T09:00:00Z', '7d')], 'Usage limit until Mon 10:00'],
      ['not that of a full week of one model', 'Usage limit', [full(before(-540)), full('2027-01-04T09:00:00Z', '7d', 'Opus')], 'Usage limit until 22:00'],
      ['that week where nothing else is full', 'Usage limit', [full('2027-01-04T09:00:00Z', '7d', 'Opus')], 'Usage limit until Mon 10:00'],
      ['none that is full', 'Usage limit', [{ name: '5 h', window: '5h', percent: 99.9, resetsAt: before(-540) }], 'Usage limit'],
      ['one without an end', 'Usage limit', [full()], 'Usage limit'],
      ['an end before it stopped', 'Usage limit', [full(before(38))], 'Usage limit'], // of an earlier limit
      ['an end that has passed since', 'Usage limit', [full(before(10))], 'Usage limit until 12:50'],
      ['no limits', 'Usage limit', undefined, 'Usage limit'],
      ['another reason', 'Error from the API', [full(before(-540))], 'Error from the API'],
    ])('%s', async (_, reason, limits, said) => {
      vi.stubEnv('TZ', 'Europe/Berlin')
      Object.assign(server.wall, {
        sessions: [session('it', 'mini', { state: 'stopped', since: before(37), summary: '', reason, details: { limits } })],
      })
      await show()
      expect(tile(/No project/).querySelector('.t')!.textContent).toBe(said)
      expect(tile(/No project/).title.split('\n')).toContain(said)
      await user.click(tile(/No project/))
      expect(textOf(screen.getByRole('dialog'))).toContain(`No project ${said} Where`)
    })
  })

  test('team: what the others see too, and nothing in place of an empty summary', async () => {
    nameless()
    await show('team')
    expect(textOf(tile(/ORCH-5/))).toMatch(/^A Ana ▸ Working 5m ORCH-5 fix$/)
    expect(textOf(tile(/ORCH-1/))).toMatch(/ORCH-1 ~\/a fix$/) // one's own folder, and no text of one's own alone
    expect(textOf(tile(/ORCH-4/))).toMatch(/ORCH-4 fix$/)
    expect(screen.getByRole('main').outerHTML).not.toMatch(/Made up|Usage limit|Another title/)
    expect(textOf(screen.getByRole('main'))).toContain('which command, which repository, the summary, and the state')
  })

  test('the panel says why a session waits, and what it is about', async () => {
    nameless()
    await show()
    await user.click(tile(/ORCH-4/))
    expect(textOf(screen.getByRole('dialog'))).toContain('ORCH-4 · fix Usage limit Another title')
  })
})

test('the frame says what the signs mean', async () => {
  await show()
  expect(textOf(screen.getByRole('list', { name: 'Signs' }))).toContain(
    '! Needs you × Stopped: limit or error ✓ Done, waiting for a new command ▸ Working ? No signal')
})

describe('paper drawing', () => {
  test('a card for each machine, with its desktops and more of each session', async () => {
    server.wall.sessions[1]!.details = { plan: 'Personal', contextPercent: 61.8 }
    await show('paper')
    const card = region('workstation')
    expect(textOf(card)).toContain('Linux, 24 cores, 64 GB')
    expect(textOf(card)).toContain('Room for 2 more')
    const desktop = within(card).getByRole('group', { name: 'Screen 1, desktop 1' })
    expect(tiles(desktop)).toEqual(['w-one', 'w-two'])
    expect(textOf(tile(/w-one/, desktop))).toContain('Needs you 12m S1D1P2 LAMP-4-05 design Asks')
    expect(textOf(tile(/w-one/, desktop))).toMatch(/Lantern · Personal 61%$/)
    // Each line can be cut, so all of it stands in the title too.
    expect(tile(/w-one/, desktop).title.split('\n')).toEqual([
      'Needs you, 12 min, S1D1P2', 'LAMP-4-05 · design', 'Asks which of two interfaces to keep', 'summary of w-one',
      'Lantern · Personal', 'context 61%',
    ])
    expect(tiles(within(region('macbook')).getByRole('group', { name: 'Not placed' }))).toEqual(['b-loose'])
    expect(within(region('mini')).queryAllByRole('group')).toEqual([])
  })
})

describe('who needs me first', () => {
  test('the list in full, and a map of the machines with every session', async () => {
    await show('needs-me')
    const next = region('Go here next')
    expect(tiles(next)).toEqual(['w-one', 'b-one', 'b-loose', 'w-three'])
    expect(textOf(tile(/w-one/, next))).toContain('desktop 1, part 2 (S1D1P2)')
    expect(textOf(tile(/w-three/, next))).toContain('desktop 3 (S1D3)')
    expect(tiles(region('workstation'))).toEqual(['w-one', 'w-two', 'w-three'])
    expect(tiles(region('macbook'))).toEqual(['b-one', 'b-loose'])
    expect(tiles(region('mini'))).toEqual(['i-early', 'i-late'])
  })
})

describe('by project', () => {
  test("one's own sessions under their project, no project last, and where each reports to", async () => {
    await show('project')
    expect(screen.getAllByRole('region').map(r => within(r).getByRole('heading').textContent))
      .toEqual(['Lantern', 'Orchard', 'No project'])
    const orchard = region('Orchard')
    expect(textOf(orchard)).toContain('2 sessions')
    expect(textOf(orchard)).toContain('1 stopped')
    expect(textOf(orchard)).toContain('reports to: watch.example.com and home.example.com:8443')
    expect(tiles(orchard)).toEqual(['b-one', 'w-two'])
    expect(textOf(tile(/b-one/, orchard))).toContain('macbook S1D1P1')
    expect(textOf(region('Lantern'))).toContain('1 needs you')
    expect(textOf(region('No project'))).not.toContain('reports to')
    expect(textOf(region('No project'))).toContain('2 done')
  })
})

describe('team', () => {
  test('two people on one Epic, and everybody by person, one\'s own first', async () => {
    await show('team')
    const orchard = region('Orchard')
    expect(textOf(orchard)).toContain('Two people on ORCH-010-03: you (fix) and Ana (design)')
    expect(textOf(orchard)).toContain('3 sessions, 2 people')
    const names = within(orchard).getAllByRole('button').map(b => /You|Ana/.exec(b.textContent)![0])
    expect(names).toEqual(['You', 'You', 'Ana'])
    expect(textOf(region('Lantern'))).not.toContain('people on')
    expect(screen.queryByRole('region', { name: 'No project' })).toBeNull()
  })

  test('three people on one Epic', async () => {
    server.wall.sessions.push(session('third', undefined, {
      ...on('orchard', 'ORCH-010-03', 'scan'), mine: false, person: { id: 'x', name: 'Zoe' } }))
    await show('team')
    expect(textOf(region('Orchard'))).toContain('Three people on ORCH-010-03: you (fix), Ana (design) and Zoe (scan)')
  })

  test("a person's picture, or the first letter", async () => {
    server.wall.sessions.at(-1)!.person = { ...ana, picture: 'https://pictures.example.com/ana.png' }
    await show('team')
    const picture = region('Orchard').querySelector('img')!
    expect(picture.getAttribute('src')).toBe('https://pictures.example.com/ana.png')
    act(() => { picture.dispatchEvent(new Event('error')) })
    expect(region('Orchard').querySelector('img')).toBeNull()
    expect(textOf(tile(/Comparing/))).toContain('A Ana')
  })
})

describe('the panel', () => {
  beforeEach(() => vi.stubEnv('TZ', 'UTC'))
  afterEach(() => vi.unstubAllEnvs())
  const dialog = () => screen.getByRole('dialog')

  test.each<View>(['grid', 'paper', 'needs-me', 'project', 'team'])(
    '%s: a click and Enter open it, Escape and Close close it and give the focus back', async (view) => {
      await show(view)
      const from = tile(/w-one/)
      await user.click(from)
      expect(textOf(dialog())).toContain('LAMP-4-05 · design')
      screen.getByRole('dialog', { name: 'LAMP-4-05 · design' })
      expect(dialog().contains(document.activeElement)).toBe(true)
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(from)
      await user.keyboard('{Enter}')
      await user.click(within(dialog()).getByRole('button', { name: 'Close' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(from)
    })

  test('it keeps the focus inside, and a click beside it closes it', async () => {
    await show()
    await user.click(tile(/h-grey/)) // this one has two buttons
    const [close, dismiss] = within(dialog()).getAllByRole('button')
    expect(document.activeElement).toBe(close)
    await user.tab()
    expect(document.activeElement).toBe(dismiss)
    await user.tab()
    expect(document.activeElement).toBe(close)
    await user.tab({ shift: true })
    expect(document.activeElement).toBe(dismiss)
    await user.click(within(dialog()).getByRole('heading', { level: 2 }))
    await user.tab()
    expect(document.activeElement).toBe(close)
    screen.getByRole('dialog')
    await user.click(dialog().parentElement!)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(tile(/h-grey/))
  })

  test('text can be marked with the mouse past its edge', async () => {
    await show()
    await user.click(tile(/w-one/))
    await user.pointer([
      { keys: '[MouseLeft>]', target: within(dialog()).getByText('w-one') },
      { target: dialog().parentElement! }, { keys: '[/MouseLeft]', target: dialog().parentElement! },
    ])
    act(() => { dialog().parentElement!.click() }) // what a browser sends to the parent of both
    dialog()
  })

  const full: Required<Details> = {
    folder: '/home/marko/dev/orchard', repo: 'orchard-tools', addedFolders: ['/srv/specs', '/srv/docs'], branch: 'fix/ORCH-010-03',
    worktree: 'orchard-fix', linesAdded: 57, linesRemoved: 9, uncommittedAdded: 4, uncommittedRemoved: 1,
    contextPercent: 61, contextWindow: 1_000_000, compactAt: 400_000, compactSet: 1_000_000, autoCompact: false, tokensIn: 244_000, tokensOut: 11_000, costUsd: 4.2,
    model: 'Opus 5.6', effort: 'high', thinking: true, agent: 'design-reviewer', account: 'work account',
    accountId: '5c1e9a0b7d42f386', organization: 'Orchard Ltd', limitsAt: before(14),
    plan: 'Enterprise', limits: [
      { name: '5h', window: '5h', percent: 42, resetsAt: before(-116.5) },
      { name: '7d-opus', window: '7d', model: 'Opus', percent: 93, note: 'shared by all' },
      { name: 'usage', window: 'month', percent: 8, spent: 42.42, budget: 500 }, { name: 'tokens', percent: 3 },
    ], claudeVersion: '2.1.358', shipwrightVersion: '1.212.1', name: 'S1D1P10 later on', title: 'Login fails at night',
    runningMs: 9_000_000,
  }
  // What the panel says of each field, and of no other. The id of the account is there to tell two apart,
  // and says nothing to a person. The size that is set for compacting is said where another one is in force.
  const says: Record<Exclude<keyof Details, 'accountId' | 'compactSet'>, string[]> = {
    folder: ['Folder /home/marko/dev/orchard'], repo: ['Repository orchard-tools'], addedFolders: ['Added folders /srv/specs', '/srv/docs'],
    branch: ['Branch fix/ORCH-010-03'], worktree: ['Worktree orchard-fix'],
    linesAdded: ['+57'], linesRemoved: ['-9'], uncommittedAdded: ['+4'], uncommittedRemoved: ['-1'],
    contextPercent: ['Context 61%'], contextWindow: ['window 1M'], compactAt: ['Claude compacts near 400k'],
    autoCompact: ['Claude does not compact by itself here'], tokensIn: ['in 244k'], tokensOut: ['out 11k'],
    costUsd: ['Cost $4.20'], model: ['Opus 5.6'], effort: ['effort high'], thinking: ['thinking on'],
    agent: ['Agent design-reviewer'], account: ['work account'], plan: ['Enterprise'],
    limits: ['5 hours 42% starts again 13:56', '7 days, Opus 93% shared by all', 'Budget 8% $42.42 of $500 monthly', 'tokens 3%'],
    organization: ['Orchard Ltd'], limitsAt: ['as of 14 min ago'],
    claudeVersion: ['Claude Code 2.1.358'], shipwrightVersion: ['Shipwright 1.212.1'], name: ['Name S1D1P10 later on'],
    title: ["Claude's title Login fails at night"],
    runningMs: ['Running 2 h 30 min'],
  }

  test.each(Object.keys(says) as (keyof typeof says)[])('it shows %s where it is there, and only there', async (field) => {
    const { [field]: one, ...others } = full
    server.wall.sessions[0]!.details = { [field]: one }
    await show()
    await user.click(tile(/w-two/))
    for (const text of says[field]) expect(textOf(dialog())).toContain(text)
    cleanup()
    server.asked = []
    server.wall.sessions[0]!.details = others
    await show()
    await user.click(tile(/w-two/))
    for (const text of says[field]) expect(textOf(dialog())).not.toContain(text)
    expect(textOf(dialog())).not.toMatch(/undefined|NaN|null/)
  })

  test('it shows what the wall has beside the details', async () => {
    Object.assign(server.wall.sessions[1]!,
      { kind: 'background', container: { name: 'lantern-48213', version: '0.11.0', mode: 'restricted', cpus: 4, memoryBytes: 8 * 2 ** 30 }, epic: { key: 'LAMP-4-05', title: 'Export of reading lists' } })
    await show()
    await user.click(tile(/w-one/))
    for (const text of [
      'Needs you, 12 min', 'Asks which of two interfaces to keep', 'Machine workstation, Linux, x86_64',
      'Place screen 1, desktop 1, part 2', 'Container lantern-48213, 0.11.0, restricted, 4 cores, 8 GB', 'Project Lantern', 'Runs in the background',
      'Epic LAMP-4-05, Export of reading lists', 'Command /design, started 50 min ago',
      'ID w-one', 'Started 1 h ago', 'Last heard of just now',
    ]) expect(textOf(dialog())).toContain(text)
    expect(textOf(dialog())).not.toContain('Claude Code')
    expect(within(dialog()).queryByRole('heading', { name: 'Context and limits' })).toBeNull()
  })

  test('how much of the context that is, and what happens when it is full', async () => {
    server.wall.sessions[0]!.details = { contextPercent: 61, contextWindow: 1_000_000, tokensIn: 244_000, compactAt: 400_000, autoCompact: true }
    await show()
    await user.click(tile(/w-two/))
    expect(textOf(dialog())).toContain('Context and limits Context 61% 244k of 400k, Claude compacts near 400k')
  })

  test('a command that has ended, and a limit that was reset since', async () => {
    Object.assign(server.wall.sessions[0]!, {
      ...on('orchard', 'ORCH-010-03', 'fix', { endedAt: before(8) }),
      details: { limits: [{ name: '5 h', window: '5h', percent: 100, resetsAt: before(1) }], thinking: false },
    })
    await show()
    await user.click(tile(/w-two/))
    expect(textOf(dialog())).toContain('Command /fix, ended 8 min ago')
    expect(textOf(dialog())).toContain('5 hours 0% free again since 11:59')
    expect(textOf(dialog())).toContain('thinking off')
  })

  test("a colleague's session has a person and no machine, no details", async () => {
    await show('team')
    await user.click(tile(/Comparing/))
    for (const text of ['Ana', 'Working, 5 min', 'Project Orchard', 'Epic ORCH-010-03', 'Command /design'])
      expect(textOf(dialog())).toContain(text)
    expect(within(dialog()).queryByRole('heading', { name: 'Where' })).toBeNull()
    expect(textOf(dialog())).not.toMatch(/Machine|Folder|Claude|ID/)
    expect(within(dialog()).queryByRole('button', { name: 'Dismiss' })).toBeNull()
  })

  test('Dismiss stands in the panel alone, and only where it is allowed', async () => {
    await show()
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull()
    await user.click(tile(/w-one/))
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull()
    await user.keyboard('{Escape}')
    await user.click(tile(/h-grey/))
    server.wall.sessions = server.wall.sessions.filter(s => s.id !== 'h-grey')
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(asked('POST /sessions/h-grey/dismiss')).toBe(1)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByText(/h-grey/)).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('main')) // its tile is gone
  })

  test('when Dismiss goes away while it has the focus, the focus stays in the panel', async () => {
    await show()
    await user.click(tile(/h-grey/))
    screen.getByRole('button', { name: 'Dismiss' }).focus()
    server.wall.sessions.find(s => s.id === 'h-grey')!.canDismiss = false // heard of again
    await Stream.last.tell('change')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull())
    expect(document.activeElement).toBe(dialog())
  })

  test('where the reload after a dismiss fails, Dismiss can be pressed again', async () => {
    await show()
    await user.click(tile(/h-grey/))
    const button = screen.getByRole('button', { name: 'Dismiss' })
    const answer = server.answer.bind(server)
    vi.spyOn(server, 'answer').mockImplementation((method, path, body) => {
      if (method === 'POST') server.status = 500 // the next request, which is for the wall, fails
      return answer(method, path, body)
    })
    await user.click(button)
    await waitFor(() => expect(button.getAttribute('aria-disabled')).toBe('false'))
    await user.click(button)
    expect(asked('POST /sessions/h-grey/dismiss')).toBe(2)
  })

  test('a panel closed because its session left stays closed when the session is back', async () => {
    await show()
    await user.click(tile(/w-one/))
    const all = server.wall.sessions
    server.wall = { ...server.wall, sessions: all.filter(s => s.id !== 'w-one') }
    await Stream.last.tell('change')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement).toBe(screen.getByRole('main')) // its tile is gone
    server.wall = { ...server.wall, sessions: all }
    await Stream.last.tell('change')
    await waitFor(() => tile(/w-one/))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('what the server says against it is shown', async () => {
    await show()
    await user.click(tile(/h-grey/))
    server.status = 409
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(textOf(await screen.findByRole('alert'))).toContain('No')
  })

  test('it follows the wall while it is open', async () => {
    await show()
    await user.click(tile(/w-one/))
    server.wall.sessions[1]!.state = 'working'
    await Stream.last.tell('change')
    await waitFor(() => expect(textOf(dialog())).toContain('Working, 12 min'))
    expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Close' }))
  })
})

test('text from a report is shown as text', async () => {
  const text = '<img src=x onerror=alert(1)>'
  Object.assign(server.wall.sessions[1]!,
    { summary: text, reason: text, epic: { key: 'X', title: text }, details: { name: text } })
  await show()
  const w = region('workstation')
  expect(textOf(w)).toContain(text)
  await user.click(within(w).getAllByRole('button')[0]!)
  expect(textOf(screen.getByRole('dialog'))).toContain(`Name ${text}`)
  expect(document.querySelector('img')).toBeNull()
})

test('a project without a name is shown by its id', async () => {
  server.wall.projects[1]!.name = 'orchard-id'
  await show('project')
  region('orchard-id')
})

describe('after an update of the server', () => {
  beforeEach(() => sessionStorage.clear())
  afterEach(() => sessionStorage.clear())
  test('a page that cannot show what it gets says so, with a button that loads it anew', async () => {
    const reload = vi.spyOn(page, 'reload').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await show()
    server.wall = { ...server.wall, sessions: [{ ...server.wall.sessions[0]!, state: undefined as never, person: undefined as never }] }
    await Stream.last.tell('change')
    await pass(1000)
    expect(textOf(screen.getByRole('main'))).toContain('This page cannot go on. Where the server was updated, loading the page anew helps.')
    await user.click(screen.getByRole('button', { name: 'Load the page anew' }))
    expect(reload).toHaveBeenCalledTimes(1)
    // And where nobody presses it, by itself.
    await pass(4 * 60_000)
    expect(reload).toHaveBeenCalledTimes(1)
    await pass(2 * 60_000)
    expect(reload).toHaveBeenCalledTimes(2)
  })

  test('what a hidden page asks that has loaded itself anew says that nobody looks, until somebody does', async () => {
    const begin = async () => {
      vi.resetModules()
      const { App } = await import('../../web/App.tsx')
      render(<App />)
      await pass(1000)
    }
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    sessionStorage.setItem('watchbill-by-itself', '1')
    await begin()
    expect([asked('GET /me'), server.unseen]).toEqual([1, ['/me']])
    await shown('visible')
    await pass(1000)
    expect(server.unseen).toEqual(['/me'])
    expect(walls()).toBe(1)
    cleanup()
    // The next load is somebody's, also in a tab in the background.
    await shown('hidden')
    await begin()
    expect(server.unseen).toEqual(['/me'])
    cleanup()
    // And where the sign-in has ended there is nothing to keep: it waits at the sign-in.
    server.status = 401
    sessionStorage.setItem('watchbill-by-itself', '1')
    await begin()
    expect(location.pathname).toBe('/signin')
  })

  test('it loads anew by itself, by what any answer says of the version', async () => {
    vi.resetModules() // the page before could not go on, and knows that
    const [{ page }, { App }] = [await import('../../web/fresh.ts'), await import('../../web/App.tsx')]
    const reload = vi.spyOn(page, 'reload').mockImplementation(() => {})
    server.version = 'one'
    render(<App />)
    await pass(1000)
    await pass(6 * 60_000)
    expect(reload).not.toHaveBeenCalled()
    server.version = 'two'
    await pass(2 * 60_000) // it asks by itself
    expect(reload).toHaveBeenCalledTimes(1)
  })
})

describe('the frame', () => {
  test('the chosen view is saved, and opens next time', async () => {
    await show()
    const button = screen.getByRole('button', { name: 'By project' })
    expect(button.getAttribute('aria-pressed')).toBe('false')
    await user.click(button)
    expect(button.getAttribute('aria-pressed')).toBe('true')
    region('Orchard')
    expect(asked('PUT /me {"view":"project"}')).toBe(1)
    cleanup()
    render(<App />)
    await screen.findByRole('region', { name: 'Orchard' })
  })

  test('it asks again who this is whenever its page asks, but the view that is open stays', async () => {
    await show()
    server.me = { ...server.me, admin: true, view: 'team' } // as chosen in another tab
    await Stream.last.tell('change')
    await screen.findByRole('link', { name: 'People' })
    expect(screen.getByRole('button', { name: 'Grid and list' }).getAttribute('aria-pressed')).toBe('true')
    // A page that was hidden missed the event.
    await shown('hidden')
    server.me = { ...server.me, admin: false }
    await shown('visible')
    await waitFor(() => expect(screen.queryByRole('link', { name: 'People' })).toBeNull())
  })

  test('an answer about who this is that comes late does not undo a newer one', async () => {
    await show()
    const real = fetch
    const late: (() => void)[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const answer = await real(url, init)
      if (url.endsWith('/me')) await new Promise<void>((ok) => { late.push(ok) })
      return answer
    })
    await Stream.last.tell('change')
    server.me = { ...server.me, admin: true }
    await Stream.last.tell('change')
    await waitFor(() => expect(late).toHaveLength(2))
    await act(async () => { late[1]!() })
    await screen.findByRole('link', { name: 'People' })
    await act(async () => { late[0]!() })
    await pass(0)
    screen.getByRole('link', { name: 'People' })
  })

  test('five views, and People for admins only', async () => {
    await show()
    expect(within(screen.getByRole('group', { name: 'View' })).getAllByRole('button').map(b => b.textContent))
      .toEqual(['Grid and list', 'Paper drawing', 'Who needs me first', 'By project', 'Team'])
    const links = () => within(screen.getByRole('navigation')).getAllByRole('link').map(a => a.getAttribute('href'))
    expect(links()).toEqual(['/keys', '/projects', '/profile'])
    cleanup()
    server.me.admin = true
    server.asked = []
    await show()
    expect(links()).toEqual(['/people', '/keys', '/projects', '/profile'])
  })

  test('a link opens its page without a load, a view leads back to the wall, and so does Back', async () => {
    await show()
    await user.click(screen.getByRole('link', { name: 'Keys' }))
    expect(location.pathname).toBe('/keys')
    await screen.findByRole('heading', { name: 'Make a key' })
    expect(Stream.all.map(s => s.readyState === Stream.CLOSED)).toEqual([true, false]) // one stream for each page
    await user.click(screen.getByRole('button', { name: 'Paper drawing' }))
    expect(location.pathname).toBe('/')
    await screen.findByRole('region', { name: 'workstation' })
    act(() => { history.replaceState(null, '', '/profile'); dispatchEvent(new PopStateEvent('popstate')) })
    expect(screen.queryByRole('region', { name: 'workstation' })).toBeNull()
  })

  test.each(['/setup', '/signin', '/invitation/abc'])('%s stands alone and asks for nobody', async (path) => {
    history.replaceState(null, '', path)
    render(<App />)
    await pass(0)
    screen.getByRole('main')
    expect(location.pathname).toBe(path)
    expect(screen.queryByRole('navigation')).toBeNull()
    expect(server.asked[0]).toBe('GET /start')
    expect(asked('GET /me')).toBe(0)
    expect(Stream.all).toEqual([])
  })

  test('a path that is no page', async () => {
    history.replaceState(null, '', '/nothing')
    render(<App />)
    await screen.findByText('There is no such page.')
  })

  test('who is not signed in is led to sign in, at the start and later', async () => {
    server.status = 401
    render(<App />)
    await waitFor(() => expect(location.pathname).toBe('/signin'))
    cleanup()
    server.status = 200
    history.replaceState(null, '', '/')
    await show()
    server.status = 401
    await Stream.last.tell('change')
    await waitFor(() => expect(location.pathname).toBe('/signin'))
    expect(screen.queryByRole('region')).toBeNull()
    expect(Stream.last.readyState).toBe(2)
  })
})

describe('without sessions', () => {
  test('a person sees how to connect a machine', async () => {
    Object.assign(server.wall, { machines: [], sessions: [], projects: [] })
    await show()
    const main = screen.getByRole('main')
    expect(textOf(main)).toContain(`watchbill connect ${location.origin}`)
    const steps = within(main).getAllByRole('listitem').map(textOf)
    expect(steps).toEqual([
      'In Claude Code, type /workflows-core:watchbill . It sets up the command watchbill .',
      `In a terminal, not in Claude, run watchbill connect ${location.origin} . It asks for a key, which you make under Keys .`,
    ])
    expect(within(main).getByRole('link', { name: 'Keys' }).getAttribute('href')).toBe('/keys')
    const guide = within(main).getByRole('link', { name: 'The guide' })
    expect(guide.getAttribute('href')).toBe('https://github.com/ihudak/shipwright/blob/main/plugins/workflows-core/docs/commands/watchbill.md')
    expect(textOf(main)).toContain('A team sees sessions only on projects that name this server.')
  })

  test('a server for one person says nothing of a team', async () => {
    Object.assign(server.wall, { machines: [], sessions: [], projects: [] })
    server.me.team = false
    await show()
    expect(textOf(screen.getByRole('main'))).toContain('watchbill connect')
    expect(textOf(screen.getByRole('main'))).not.toContain('A team')
  })

  test("colleagues' sessions do not hide it, and stay in the view of the team", async () => {
    server.wall.sessions = server.wall.sessions.filter(s => !s.mine)
    await show('team')
    expect(textOf(screen.getByRole('main'))).toContain('watchbill connect')
    expect(textOf(region('Orchard'))).toContain('Comparing two interfaces')
  })

  test('with a session of one\'s own it is not shown', async () => {
    await show()
    expect(textOf(screen.getByRole('main'))).not.toContain('watchbill connect')
  })
})

describe('staying up to date', () => {
  const change = () => { server.wall = { ...server.wall, sessions: [session('fresh', 'mini')] } }

  test('while the server is away a line says so and the last wall stays', async () => {
    await show()
    await Stream.last.open()
    expect(screen.queryByText(/does not answer/)).toBeNull()
    server.down = true
    await Stream.last.fail()
    await screen.findByText(/The server does not answer/)
    expect(tiles(region('workstation'))).toHaveLength(3)
    server.down = false
    await Stream.last.open()
    await waitFor(() => expect(screen.queryByText(/does not answer/)).toBeNull())
  })

  test('a hidden page does not ask who is signed in again and again', async () => {
    server.down = true
    render(<App />)
    await screen.findByText(/The server does not answer/)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await pass(60_000)
    expect(asked('GET /me')).toBe(1)
  })

  test('a server that is away from the start is asked again', async () => {
    server.down = true
    render(<App />)
    await screen.findByText(/The server does not answer/)
    server.down = false
    await pass(15_000)
    await screen.findByRole('region', { name: 'workstation' })
  })

  test('it asks when the stream opens and on every change', async () => {
    await show()
    expect(Stream.last.url).toBe('/api/v1/events')
    await Stream.last.open()
    expect(walls()).toBe(2)
    change()
    await Stream.last.tell('change')
    expect(await screen.findAllByText('summary of fresh')).not.toHaveLength(0)
    expect(walls()).toBe(3)
    await beating(59_000)
    expect(walls()).toBe(3)
  })

  test('changes during an answer are asked for once more, after it', async () => {
    await show()
    await act(async () => { for (let i = 0; i < 5; i++) Stream.last.dispatchEvent(new Event('change')) })
    await pass(0)
    expect(walls()).toBe(3)
  })

  test('while the stream is down it asks every 15 seconds, and stops when it is back', async () => {
    await show()
    await Stream.last.open()
    await Stream.last.fail()
    const n = walls()
    await pass(15_000)
    expect(walls()).toBe(n + 1)
    await Stream.last.fail() // the browser's own next try
    await pass(15_000)
    expect(walls()).toBe(n + 2)
    await Stream.last.open()
    expect(walls()).toBe(n + 3)
    await beating(59_000)
    expect(walls()).toBe(n + 3)
    expect(Stream.all).toHaveLength(1)
  })

  test('a stream that the browser gave up is opened again', async () => {
    await show()
    await Stream.last.fail(Stream.CLOSED) // an answer such as 502
    expect(Stream.all).toHaveLength(1)
    await pass(15_000)
    expect(Stream.all).toHaveLength(2)
    await Stream.last.open()
    const n = walls()
    await beating(59_000)
    expect(walls()).toBe(n)
  })

  test('after "full" it closes the stream for good and asks every 15 seconds', async () => {
    await show()
    await Stream.last.open()
    await Stream.last.tell('full')
    expect(Stream.last.readyState).toBe(2)
    const n = walls()
    await pass(45_000)
    expect(walls()).toBe(n + 3)
    expect(Stream.all).toHaveLength(1)
  })

  test('a failed fetch is tried again after 15 seconds, although the stream is open', async () => {
    await show()
    await Stream.last.open()
    server.down = true
    await Stream.last.tell('change')
    await screen.findByText(/does not answer/)
    const n = walls()
    await beating(15_000)
    expect(walls()).toBe(n + 1)
    server.down = false
    change()
    await beating(15_000)
    expect(walls()).toBe(n + 2)
    expect(screen.queryByText(/does not answer/)).toBeNull()
    expect(await screen.findAllByText('summary of fresh')).not.toHaveLength(0)
    await beating(45_000) // the try again is over
    expect(walls()).toBe(n + 2)
  })

  test('a page that goes asks no more, also after a failed fetch', async () => {
    await show()
    server.down = true
    await Stream.last.tell('change')
    await screen.findByText(/does not answer/)
    act(() => { history.replaceState(null, '', '/signin'); dispatchEvent(new PopStateEvent('popstate')) })
    const n = walls()
    await pass(120_000)
    expect(walls()).toBe(n)
    expect(Stream.all).toHaveLength(1)
  })

  test('while the stream is up it asks once a minute all the same', async () => {
    await show()
    await Stream.last.open()
    const n = walls()
    await beating(60_000)
    expect(walls()).toBe(n + 1)
    await beating(60_000)
    expect(walls()).toBe(n + 2)
    expect(Stream.all).toHaveLength(1)
  })

  test('it asks when the browser says that it is online again', async () => {
    await show()
    const n = walls()
    await act(async () => { dispatchEvent(new Event('online')) })
    await pass(0)
    expect(walls()).toBe(n + 1)
  })

  test('a stream that says nothing for 60 seconds is opened anew', async () => {
    await show()
    await Stream.last.open()
    await beating(100_000)
    expect(Stream.all).toHaveLength(1)
    const [first, n] = [Stream.last, walls()]
    await pass(59_000)
    expect(Stream.all).toHaveLength(1)
    await pass(1000)
    expect(Stream.all).toHaveLength(2)
    expect(first.readyState).toBe(2)
    expect(walls()).toBeGreaterThan(n)
    await Stream.last.open()
    await Stream.last.tell('change')
    expect(Stream.all).toHaveLength(2)
  })

  test('a new stream that never opens is given up too', async () => {
    await show()
    await pass(60_000)
    expect(Stream.all).toHaveLength(2)
    await pass(60_000)
    expect(Stream.all).toHaveLength(3)
  })

  test('a hidden page closes its stream, hardly asks, and asks at once when it is shown', async () => {
    await show()
    await Stream.last.open()
    await shown('hidden')
    expect(Stream.last.readyState).toBe(2)
    const n = walls()
    await act(async () => { dispatchEvent(new Event('online')) })
    await pass(299_000)
    expect(walls()).toBe(n)
    await pass(302_000)
    expect(walls()).toBe(n + 2) // for the title of its tab
    expect(Stream.all).toHaveLength(1)
    change()
    await shown('visible')
    expect(walls()).toBe(n + 3)
    expect(Stream.all).toHaveLength(2)
    expect(await screen.findAllByText('summary of fresh')).not.toHaveLength(0)
  })

  test('a page that is hidden from the start waits until it is shown', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    render(<App />)
    await pass(60_000)
    expect(walls()).toBe(0)
    expect(Stream.all).toHaveLength(0)
    await shown('visible')
    await screen.findByRole('region', { name: 'workstation' })
  })

  test('a hidden page does not try again after a failure, until it is shown', async () => {
    await show()
    server.down = true
    await Stream.last.tell('change')
    await shown('hidden')
    const n = walls()
    await pass(60_000)
    expect(walls()).toBe(n)
  })

  test('after "full" a page that is shown again asks, and opens no stream', async () => {
    await show()
    await Stream.last.tell('full')
    await shown('hidden')
    const n = walls()
    await shown('visible')
    expect(walls()).toBe(n + 1)
    await pass(15_000)
    expect(walls()).toBe(n + 2)
    expect(Stream.all).toHaveLength(1)
  })

  test('after a sleep the ages are right before a new wall has come', async () => {
    await show()
    await shown('hidden')
    vi.setSystemTime(Date.now() + 2 * 3_600_000) // asleep: the timers stood still
    server.down = true
    await shown('visible')
    expect(textOf(tile(/w-one/, region('workstation')))).toContain('2h')
  })

  test('an answer that waited out a sleep gives no age that is too short', async () => {
    await show()
    let answer = () => {}
    const real = fetch
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      const res = await real(...args) // the server answers with its time of now
      await new Promise<void>((done) => { answer = done })
      return res
    })
    await Stream.last.tell('change')
    vi.setSystemTime(Date.now() + 2 * 3_600_000)
    await act(async () => answer())
    await pass(0)
    expect(textOf(tile(/w-one/, region('workstation')))).toContain('2h')
  })

  test.each(['2001-01-01T00:00:00Z', '2031-01-01T00:00:00Z'])(
    'a browser clock that says %s gives the same ages, after each fetch', async (wrong) => {
      vi.setSystemTime(wrong)
      await show()
      const grid = () => textOf(tile(/w-one/, region('workstation')))
      expect(grid()).toContain('12m')
      vi.setSystemTime(Date.now() + 3_600_000) // somebody sets the clock
      await Stream.last.tell('change')
      await pass(0)
      expect(grid()).toContain('12m')
    })

  test("times go on by themselves, from the server's clock", async () => {
    vi.setSystemTime('2031-01-01T00:00:00Z') // the browser's is wrong
    await show()
    const grid = region('workstation')
    expect(textOf(tile(/w-one/, grid))).toContain('12m')
    server.down = true // no later wall says what time it is
    await pass(60_000)
    expect(textOf(tile(/w-one/, grid))).toContain('13m')
  })
})

describe('the repository and the folder', () => {
  const LONG = `${'bookstore-'.repeat(5)}warehouse` // 59 characters
  // Of one's own: in the folder of the repository, elsewhere, and without a folder. And a colleague's.
  const four = () => Object.assign(server.wall, {
    sessions: [
      session('in', 'mini', {
        ...on('orchard', 'ORCH-1', 'fix'), ...at(1, 1, 'P1'), state: 'done', repo: 'orchard-app',
        details: { folder: '/home/marko/dev/orchard-app' },
      }),
      session('out', 'mini', {
        ...on('orchard', 'ORCH-2', 'fix'), state: 'done', repo: 'bookstore-api',
        details: { folder: '/home/marko/dev/specs' },
      }),
      session('bare', undefined, { ...on('orchard', 'ORCH-3', 'fix'), state: 'done', repo: LONG }),
      session('theirs', undefined, {
        ...on('orchard', 'ORCH-4', 'design'), person: ana, mine: false, repo: 'bookstore-web' }),
    ],
  })
  const ALL: View[] = ['grid', 'paper', 'needs-me', 'project', 'team']
  const card = (key: string) => {
    const all = screen.getAllByRole('button', { name: new RegExp(key) })
    return all.find(b => !b.classList.contains('cell')) ?? all[0]!
  }
  const chips = (key: string) => [...card(key).querySelectorAll('.chip')].map(e => e.textContent)
  const folders = (key: string) => [...card(key).querySelectorAll('.path')].map(e => [
    e.textContent, e.getAttribute('title'), e.querySelector('strong')?.textContent,
  ])

  test.each<View>(ALL)('%s: once where it is the name of the folder, else both, the repository first', async (view) => {
    four()
    await show(view)
    expect([chips('ORCH-1'), folders('ORCH-1')]).toEqual([
      [], [['~/dev/orchard-app', '~/dev/orchard-app', 'orchard-app']],
    ])
    expect([chips('ORCH-2'), folders('ORCH-2')]).toEqual([
      ['bookstore-api'], [['~/dev/specs', '~/dev/specs', undefined]],
    ])
    expect(card('ORCH-2').innerHTML.indexOf('bookstore-api')).toBeLessThan(card('ORCH-2').innerHTML.indexOf('~/dev/specs'))
    expect([chips('ORCH-3'), folders('ORCH-3')]).toEqual([[LONG], []])
    expect(card('ORCH-3').querySelector('.chip')!.getAttribute('title')).toBe(LONG)
    // In full in the title of the card, which a small card cuts.
    expect(card('ORCH-1').title.split('\n')).toContain('~/dev/orchard-app')
    expect(card('ORCH-2').title.split('\n')).toEqual(expect.arrayContaining(['bookstore-api', '~/dev/specs']))
    expect(card('ORCH-3').title.split('\n')).toContain(LONG)
  })

  // A second clone is called orchard-app-4: its name holds the repository's, and both would be cut.
  test.each<[string, string, string, [string[], string, string | undefined]]>([
    ['is it and a number', 'orchard-app', '/workspace/orchard-app-4', [[], '/workspace/orchard-app-4', 'orchard-app-4']],
    ['is it and a number, after a dot', 'orchard-app', '/workspace/orchard-app.12', [[], '/workspace/orchard-app.12', 'orchard-app.12']],
    ['is it and a number, after a line', 'orchard-app', '/workspace/orchard-app_3', [[], '/workspace/orchard-app_3', 'orchard-app_3']],
    ['is another name that begins with it', 'bookstore', '/srv/bookstore-api', [['bookstore'], '/srv/bookstore-api', undefined]],
    ['is another name with a number', 'bookstore', '/srv/bookstore-api-4', [['bookstore'], '/srv/bookstore-api-4', undefined]],
    ['goes on after the number', 'bookstore', '/srv/bookstore-2-old', [['bookstore'], '/srv/bookstore-2-old', undefined]],
    ['is it and a number, and a slash', 'orchard-app', '/workspace/orchard-app-4/', [[], '/workspace/orchard-app-4', 'orchard-app-4']],
    ['holds it elsewhere', 'orchard-app', '/srv/my-orchard-app', [['orchard-app'], '/srv/my-orchard-app', undefined]],
    ['is shorter', 'orchard-app', '/srv/orchard', [['orchard-app'], '/srv/orchard', undefined]],
    ['has it in a folder above', 'orchard-app', '/srv/orchard-app/web', [['orchard-app'], '/srv/orchard-app/web', undefined]],
  ])('where the last part of the folder %s', async (_, repo, folder, [chip, path, strong]) => {
    Object.assign(server.wall, { sessions: [session('it', 'mini', { ...on('orchard', 'ORCH-7', 'fix'), repo, details: { folder } })] })
    for (const view of ['grid', 'paper', 'project', 'team'] as const) {
      server.asked = []
      await show(view)
      expect([chips('ORCH-7'), folders('ORCH-7')]).toEqual([chip, [[path, folder, strong]]])
      expect(card('ORCH-7').title.split('\n')).toContain(folder)
      cleanup()
    }
  })

  test("needs-me: the small map says them to a screen reader too", async () => {
    four()
    await show('needs-me')
    const said = [...screen.getByRole('main').querySelectorAll('.cell .unseen')].map(e => e.textContent).join('\n')
    for (const text of ['~/dev/orchard-app', 'bookstore-api', '~/dev/specs']) expect(said).toContain(text)
  })

  test('team: the repository stands right after the person and the Epic, without a folder for others', async () => {
    four()
    await show('team')
    expect(textOf(card('ORCH-4'))).toMatch(/^A Ana ▸ Working 5m ORCH-4 bookstore-web design summary of theirs$/)
    expect(folders('ORCH-4')).toEqual([])
    expect(textOf(card('ORCH-2'))).toMatch(/ORCH-2 bookstore-api ~\/dev\/specs fix summary of out$/)
    expect(textOf(screen.getByRole('main'))).toContain('which command, which repository, the summary')
    expect(textOf(screen.getByRole('main'))).toContain('never see the path of your folder')
  })

  test.each<View>(ALL)('%s: without one, nothing stands there', async (view) => {
    await show(view)
    const main = screen.getByRole('main')
    expect(main.querySelectorAll('.chip.cut')).toHaveLength(0)
    // The one session with a folder has its folder, and no other card an empty element.
    const all = [...main.querySelectorAll('.work')]
    expect(all.filter(e => !e.textContent)).toEqual([])
    if (view !== 'needs-me') expect(textOf(tile(/w-two/))).toContain('ORCH-010-03')
  })

  test.each([['bookstore-api', 'out'], ['bookstore-web', 'theirs']])(
    'the panel says the repository %s beside the command', async (repo, id) => {
      four()
      await show('team')
      await user.click(tile(new RegExp(`summary of ${id}`)))
      expect(textOf(screen.getByRole('dialog'))).toMatch(new RegExp(`Command /\\w+, started 50 min ago Repository ${repo}`))
    })

  test("one's own card and panel say where the changes are made now, and another's what the team may see", async () => {
    four()
    server.wall.sessions[0]!.details = { folder: '/home/marko/dev/orchard-app', repo: 'notes' }
    await show('team')
    expect(chips('ORCH-1')).toEqual(['notes'])
    expect(folders('ORCH-1')).toEqual([['~/dev/orchard-app', '~/dev/orchard-app', undefined]])
    expect(chips('ORCH-4')).toEqual(['bookstore-web'])
    await user.click(card('ORCH-1'))
    expect(textOf(screen.getByRole('dialog'))).toContain('Repository notes A team gets orchard-app')
    expect(textOf(screen.getByRole('main'))).toContain('Your own cards show where you work now')
  })

  // What a team gets is said where there can be a team: a project with an identity of its own.
  test.each<[string, string | undefined, string, string | null]>([
    ['no project', undefined, 'notes', null],
    ['a private project', 'addr:0123abc', 'notes', null],
    ['a project, and one name', 'orchard', 'orchard-app', null],
    ['a project, and two names', 'orchard', 'notes', 'A team gets orchard-app'],
  ])('the panel of a session with %s', async (_, project, now, said) => {
    Object.assign(server.wall, {
      sessions: [session('it', 'mini', {
        ...(project && { project }), repo: 'orchard-app', details: { repo: now },
      })],
    })
    await show()
    await user.click(tile(/summary of it/))
    const text = textOf(screen.getByRole('dialog'))
    expect(text).toContain(`Repository ${now}`)
    if (said) expect(text).toContain(`Repository ${now} ${said}`)
    else expect(text).not.toMatch(/A team gets|Others see/)
  })

  test('the direction of a name is its own', async () => {
    four()
    await show('team')
    expect(card('ORCH-4').querySelector('.chip')!.getAttribute('dir')).toBe('auto')
    expect(card('ORCH-1').querySelector('.path strong bdi')!.getAttribute('dir')).toBe('auto')
  })

  test('two in one repository are no warning', async () => {
    server.wall.sessions.find(s => s.id === 'w-two')!.repo = 'orchard-app'
    server.wall.sessions.at(-1)!.repo = 'orchard-app'
    server.wall.sessions.at(-1)!.epic = { key: 'ORCH-9' }
    await show('team')
    expect(textOf(region('Orchard'))).not.toContain('people on')
  })
})

describe('the repositories in the head of a project', () => {
  const of = (id: string, repo: string | undefined, more: Partial<WallSession> = {}) =>
    session(id, undefined, { ...on('orchard', `ORCH-${id}`, 'fix'), ...(repo && { repo }), ...more })
  const theirs = { person: ana, mine: false }
  const orchard = () => Object.assign(server.wall, {
    sessions: [
      of('one', 'bookstore-web'), of('two', 'bookstore-api'), of('three', undefined),
      of('four', 'orchard-app', { details: { repo: 'bookstore-api' } }), // one's own: where it is now
      of('five', 'bookstore-api', theirs),
    ],
  })
  const buttons = () => within(region('Orchard')).queryAllByRole('button').filter(b => b.hasAttribute('aria-pressed'))
  const named = () => buttons().map(b => textOf(b))
  const button = (name: string) => buttons().find(b => textOf(b).startsWith(name))!
  const cards = () => [...region('Orchard').querySelectorAll('button.s')]
  const ids = () => cards().map(b => /summary of (\w+)/.exec(textOf(b))![1])
  const dimmed = () => cards().filter(b => b.classList.contains('dim')).map(b => /summary of (\w+)/.exec(textOf(b))![1])
  const pressed = () => buttons().filter(b => b.getAttribute('aria-pressed') === 'true').map(b => textOf(b))
  const change = async (more: () => void) => {
    more()
    await Stream.last.tell('change')
    await pass(1000)
  }

  test.each<View>(['project', 'team'])('%s: they are counted, and a pressed one dims the others and moves nothing', async (view) => {
    orchard()
    await show(view)
    // In the view by project, which is of one's own alone, the colleague's session is not counted.
    expect(named()).toEqual([view === 'team' ? 'bookstore-api 3' : 'bookstore-api 2', 'bookstore-web 1'])
    expect([pressed(), dimmed()]).toEqual([[], []])
    const order = ids()
    await user.click(button('bookstore-api'))
    expect(pressed()).toEqual([expect.stringMatching(/^bookstore-api/)])
    expect(dimmed()).toEqual(['one', 'three'])
    expect(ids()).toEqual(order)
    await user.click(button('bookstore-web')) // one at a time
    expect([pressed(), dimmed().length]).toEqual([['bookstore-web 1'], order.length - 1])
    await user.click(button('bookstore-web'))
    expect([pressed(), dimmed()]).toEqual([[], []])
  })

  test('by the keyboard too', async () => {
    orchard()
    await show('team')
    button('bookstore-web').focus()
    await user.keyboard('{Enter}')
    expect(pressed()).toEqual(['bookstore-web 1'])
    await user.keyboard(' ')
    expect(pressed()).toEqual([])
  })

  test('one that has no session any more lets go, and stays let go when it comes back', async () => {
    orchard()
    await show('team')
    server.wall.sessions.push(of('six', 'lantern-firmware'))
    await change(() => {})
    await user.click(button('bookstore-web'))
    const one = server.wall.sessions[0]!
    await change(() => { one.repo = 'bookstore-api' })
    expect([pressed(), dimmed()]).toEqual([[], []])
    await change(() => { one.repo = 'bookstore-web' })
    expect([pressed(), dimmed()]).toEqual([[], []])
  })

  test('with one repository there are no buttons, and nothing stays dimmed', async () => {
    orchard()
    await show('team')
    await user.click(button('bookstore-web'))
    await change(() => { for (const s of server.wall.sessions) if (s.repo !== 'bookstore-web') { delete s.repo; delete s.details } })
    expect([named(), dimmed()]).toEqual([[], []])
    expect(screen.queryByRole('group', { name: 'Repositories' })).toBeNull()
  })

  test('nothing is stored', async () => {
    orchard()
    await show('team')
    await user.click(button('bookstore-web'))
    await user.click(screen.getByRole('button', { name: 'By project' }))
    await user.click(screen.getByRole('button', { name: 'Team' }))
    expect([pressed(), dimmed()]).toEqual([[], []])
    expect(server.asked.filter(line => line.startsWith('PUT')).join()).not.toContain('bookstore')
    expect(localStorage.length + sessionStorage.length).toBe(0)
  })
})

describe('what a card says of a reason and of the text', () => {
  const it = (more: Partial<WallSession>) => Object.assign(server.wall, { sessions: [session('it', 'mini', { summary: 'reading lists', ...more })] })
  const lines = () => [...screen.getByRole('main').querySelectorAll('.card .t > span')].map(e => e.textContent)
  const one = () => screen.getByRole('main').querySelector('.card')!

  test.each<View>(['grid', 'paper', 'project'])('%s: a line for each where there are two, so that the name a person gave it stays', async (view) => {
    it({ state: 'needs-you', reason: 'Asks which of two interfaces to keep', project: 'orchard' })
    await show(view)
    expect(lines()).toEqual(['Asks which of two interfaces to keep', 'reading lists'])
    expect(one().querySelector('.t')!.classList.contains('two')).toBe(true)
    cleanup()
    it({ project: 'orchard' })
    server.asked = []
    await show(view)
    expect(lines()).toEqual(['reading lists'])
    expect(one().querySelector('.t')!.classList.contains('two')).toBe(false)
  })

  test('the time of a usage limit stands first where it shares the room, and in full in the title', async () => {
    it({ state: 'stopped', reason: 'Usage limit until 21:00' })
    await show()
    expect(lines()).toEqual(['until 21:00 · usage limit', 'reading lists'])
    expect((one() as HTMLElement).title.split('\n')).toContain('Usage limit until 21:00')
    cleanup()
    it({ state: 'stopped', reason: 'Usage limit until 21:00', summary: '' })
    server.asked = []
    await show()
    expect(lines()).toEqual(['Usage limit until 21:00'])
  })
})

describe('the foot of a card', () => {
  const own = (contextPercent?: number, more: Details = {}) => ({ details: { folder: '/home/marko/dev/notes', ...(contextPercent !== undefined && { contextPercent }), ...more } })
  const three = (...details: Partial<WallSession>[]) => Object.assign(server.wall, {
    sessions: [...details.map((d, i) => session(`s${i}`, 'mini', { ...on('orchard', `ORCH-${i}`, 'fix'), ...d })),
      session('theirs', undefined, { ...on('orchard', 'ORCH-9', 'design'), person: ana, mine: false })],
  })
  const foots = () => [...screen.getByRole('main').querySelectorAll('.card')].map(c => c.querySelector('.foot') && textOf(c.querySelector('.foot')!))
  const footed = () => screen.getByRole('main').querySelector('.footed') !== null

  test.each<View>(['grid', 'paper', 'project', 'team'])('%s: context, model and effort, on one\'s own cards alone', async (view) => {
    three(own(61.9, { model: 'Opus 5.6', effort: 'high', tokensIn: 610_000 }), own(), own(7, { model: 'Sonnet 5.6', tokensIn: 70_000 }))
    await show(view)
    expect(foots()).toEqual(['61% Opus 5.6 · high', null, '7% Sonnet 5.6', ...view === 'team' ? [null] : []])
    expect(footed()).toBe(true) // all of them have the room
    const bars = [...screen.getByRole('main').querySelectorAll('.foot .fill')]
    expect(bars.map(b => b.className)).toEqual(['fill ctx-some', 'fill ctx-low'])
    expect(bars.map(b => b.querySelector('u')!.style.width)).toEqual(['61%', '7%'])
    expect(tile(/ORCH-0/).title.split('\n').at(-1)).toBe('context 61%, Opus 5.6, effort high')
  })

  test('without any such value there is no room for it', async () => {
    three(own(), {})
    await show()
    expect([foots(), footed()]).toEqual([[null, null], false])
  })

  test("a colleague's is not known, and gives no room", async () => {
    three(own())
    server.wall.sessions.at(-1)!.details = { contextPercent: 50 } // the server never sends it
    await show('team')
    expect([foots(), footed()]).toEqual([[null, null], false])
  })
})

describe('the list beside the wall', () => {
  const full = (id: string, contextPercent: number | undefined, more: Partial<WallSession> = {}) => session(id, 'mini', {
    ...at(1, 1, `P1 ${id}`),
    details: { folder: '/home/marko/x', ...(contextPercent !== undefined && {
      contextPercent, contextWindow: 1_000_000, tokensIn: contextPercent * 4000, compactAt: 400_000, model: 'Opus 5.6', effort: 'high' }) },
    ...more,
  })
  const sessions = () => Object.assign(server.wall, {
    sessions: [
      full('low', 3), full('busy', 96, on('orchard', 'ORCH-1', 'fix')), full('done', 85, { state: 'done' }),
      full('asks', 80, { state: 'needs-you', reason: 'Asks' }), full('stopped', 99, { state: 'stopped', reason: 'Usage limit' }),
      // Before their first answer, for as long as the test runs: of an older one it is said that nobody knows its size.
      full('none', undefined, { startedAt: before(-60) }), full('nothing', undefined, { startedAt: before(-60) }),
    ],
  })
  const choice = (name: string | RegExp) => within(screen.getByRole('group', { name: 'List' })).getByRole('button', { name })
  const list = () => [...region('Context').querySelectorAll('button.s')].map(b => textOf(b))

  test.each<View>(['grid', 'needs-me'])('%s: a switch of two, which is remembered', async (view) => {
    sessions()
    await show(view)
    region('Go here next')
    expect(choice('Go here next').getAttribute('aria-pressed')).toBe('true')
    await user.click(choice('Context, 4 nearly full'))
    expect(asked('PUT /me {"list":"context"}')).toBe(1)
    region('Context')
    expect(screen.queryByRole('region', { name: 'Go here next' })).toBeNull()
    cleanup()
    render(<App />)
    await screen.findByRole('region', { name: 'Context' })
    await user.click(choice('Go here next'))
    region('Go here next')
  })

  test('the fullest first, with where it is, how much that is, and a question where a person can answer it', async () => {
    sessions()
    server.me.list = 'context'
    await show()
    expect(list()).toEqual([
      'mini S1D1P1 × Stopped 5m summary of stopped 99% 396k of 400k Claude compacts near 400k Opus 5.6 · high',
      'mini S1D1P1 ▸ Working 5m ORCH-1 · fix 96% 384k of 400k Claude compacts near 400k Opus 5.6 · high',
      // The style shows two lines of what comes last.
      'mini S1D1P1 ✓ Done 5m summary of done 85% 340k of 400k Compact now, or let Claude do it? Claude compacts near 400k Opus 5.6 · high',
      'mini S1D1P1 ! Needs you 5m summary of asks 80% 320k of 400k Compact now, or let Claude do it? Claude compacts near 400k Opus 5.6 · high',
      'mini S1D1P1 ▸ Working 5m summary of low 3% 12k of 400k Claude compacts near 400k Opus 5.6 · high',
    ])
    expect(tile(/summary of done/, region('Context')).title.split('\n').slice(-4))
      .toEqual(['summary of done', 'Compact now, or let Claude do it?', 'context 85%, Opus 5.6, effort high', 'Claude compacts near 400k'])
    expect(textOf(region('Context'))).toContain("2 sessions tell no context: they need Shipwright's status line.")
    await user.click(tile(/summary of low/, region('Context')))
    screen.getByRole('dialog')
  })

  test('where Claude does not compact by itself it says so, and asks for it soon; where that is not known, neither', async () => {
    const off = { contextPercent: 85, contextWindow: 200_000, tokensIn: 170_000, autoCompact: false }
    Object.assign(server.wall, {
      sessions: [
        full('asks', undefined, { state: 'done', details: { ...off, model: 'Opus 5.6' } }),
        full('works', undefined, { details: { ...off, contextPercent: 84 } }),
        full('old', undefined, { state: 'done', details: { contextPercent: 83, contextWindow: 200_000, tokensIn: 166_000 } }),
      ],
    })
    server.me.list = 'context'
    await show()
    expect(list().map(text => text.replace(/^.*summary of /, ''))).toEqual([
      'asks 85% 170k of 200k Compact it soon: Claude does not do it by itself here. Opus 5.6',
      'works 84% 170k of 200k Claude does not compact by itself here',
      'old 83% 166k Compact now, or let Claude do it? Size of compaction not known',
    ])
  })

  test('the switch says how many are nearly full, and nothing where none is', async () => {
    sessions()
    await show()
    choice('Context, 4 nearly full')
    server.wall = { ...server.wall, sessions: [full('low', 3), full('none', undefined)] }
    await Stream.last.tell('change')
    await pass(1000)
    choice('Context')
  })

  const order = () => list().map(text => /summary of (\w+)|(ORCH-1)/.exec(text)![0])
  const turn = async () => {
    for (const s of server.wall.sessions) if (s.details?.contextPercent !== undefined) s.details = { ...s.details, contextPercent: 100 - s.details.contextPercent }
    server.wall = { ...server.wall, sessions: [...server.wall.sessions] }
    await Stream.last.tell('change')
    await pass(1000)
  }

  const first = ['summary of stopped', 'ORCH-1', 'summary of done', 'summary of asks', 'summary of low']
  const turned = first.toReversed()
  const entry = () => region('Context').querySelector<HTMLElement>('button.s')!

  test('its order follows the numbers, but never while the pointer is in it', async () => {
    sessions()
    server.me.list = 'context'
    await show()
    expect(order()).toEqual(first)
    await user.hover(entry())
    await turn()
    await pass(60_000)
    expect(order()).toEqual(first)
    expect(list()[0]).toContain('1%') // the numbers go on
    server.wall = { ...server.wall, sessions: [full('new', 100), ...server.wall.sessions.filter(s => s.id !== 'done')] }
    await Stream.last.tell('change')
    await pass(1000)
    expect(order()).toEqual([...first.filter(name => name !== 'summary of done'), 'summary of new']) // what comes stands last
    await user.unhover(entry())
    expect(order()).toEqual(['summary of new', ...turned.filter(name => name !== 'summary of done')])
  })

  test.each(['key', 'click'])('nor for 5 seconds after the last %s in it; then the focus goes with its entry', async (what) => {
    sessions()
    server.me.list = 'context'
    await show()
    const from = entry()
    const touch = async () => {
      if (what === 'key') return user.keyboard('{Shift}')
      act(() => from.click()) // as a finger does, with no pointer that stays
      await user.keyboard('{Escape}')
      expect(document.activeElement).toBe(from)
    }
    act(() => from.focus())
    await touch()
    await pass(3000)
    await touch()
    await turn()
    await pass(3900)
    expect(order()).toEqual(first)
    await pass(200)
    expect(order()).toEqual(turned)
    expect(document.activeElement).toBe(from)
    expect(textOf(from)).toContain('summary of stopped')
  })

  test('a focus alone holds nothing, and is not lost', async () => {
    sessions()
    server.me.list = 'context'
    await show()
    const from = entry()
    act(() => from.focus())
    await turn()
    expect(order()).toEqual(turned)
    expect(document.activeElement).toBe(from)
  })

  test('where the server is not told the details, there is no choice, whatever was chosen', async () => {
    for (const s of server.wall.sessions) delete s.details
    server.me.list = 'context'
    await show()
    region('Go here next')
    expect(screen.queryByRole('group', { name: 'List' })).toBeNull()
  })

  test('nobody says how full it is', async () => {
    Object.assign(server.wall, { sessions: [full('none', undefined)] })
    server.me.list = 'context'
    await show()
    expect(textOf(region('Context'))).toContain('1 session tells no context: it needs')
  })
})

describe('where Claude compacts too early', () => {
  const at = (compactAt: number, more: Details = {}): Partial<WallSession> => ({
    ...on('orchard', 'ORCH-1', 'fix'),
    details: { contextPercent: 10, contextWindow: 1_000_000, tokensIn: 40_000, compactAt, model: 'Opus 5.6', effort: 'high', ...more },
  })
  // One that was forgotten, one as it should be, and the fullest of them all.
  const three = (early: Partial<WallSession> = at(400_000)) => Object.assign(server.wall, {
    sessions: [
      session('good', 'mini', at(1_000_000)), session('early', 'mini', { ...early, epic: { key: 'ORCH-2' } }),
      session('full', 'mini', { ...at(1_000_000, { contextPercent: 97 }), epic: { key: 'ORCH-3' } }),
    ],
  })
  const warning = (words: string | RegExp = /compacts? early$/) => within(screen.getByRole('main')).queryByRole('button', { name: words })
  const WHY = 'Claude compacts near 400k, and others of yours near 1M'
  const change = async (sessions: WallSession[]) => {
    server.wall = { ...server.wall, sessions }
    await Stream.last.tell('change')
    await pass(1000)
  }
  // What a screen reader is told of it, and what is seen: the style takes the shorter where there is no room.
  const SIGN = '\u26A0\uFE0E'
  const SEEN = `Warning: ${WHY} ${SIGN} compacts near 400k`

  test.each<View>(['grid', 'paper', 'project', 'team'])('%s: the card says so in place of the model, and the others say it in the title alone', async (view) => {
    three()
    await show(view)
    const card = (text: RegExp) => tile(text, screen.getByRole('main')) // of a card
    const foot = (text: RegExp) => textOf(card(text).querySelector('.foot')!)
    expect([foot(/summary of early/), foot(/summary of good/)]).toEqual([`10% ${SEEN}`, '10% Opus 5.6 · high'])
    expect(card(/summary of early/).classList.contains('early')).toBe(true)
    expect(card(/summary of good/).classList.contains('early')).toBe(false)
    expect(card(/summary of early/).title.split('\n').slice(-2)).toEqual(['context 10%, Opus 5.6, effort high', WHY])
    expect(card(/summary of good/).title.split('\n').at(-1)).toBe('Claude compacts near 1M')
  })

  test.each<[View, View]>([['grid', 'grid'], ['paper', 'grid'], ['needs-me', 'needs-me'], ['project', 'grid'], ['team', 'grid']])(
    '%s: above the wall it says how many, and leads to them in the list by context', async (view, leads) => {
      three()
      await show(view)
      await user.click(warning('1 session compacts early')!)
      expect([server.me.view, server.me.list]).toEqual([leads, 'context'])
      const entries = within(region('Context')).getAllByRole('button')
      expect(entries.map(b => /ORCH-\d/.exec(textOf(b))![0])).toEqual(['ORCH-2', 'ORCH-3', 'ORCH-1'])
      expect(document.activeElement).toBe(entries[0])
      expect(textOf(entries[0]!)).toContain(`40k of 400k ${SIGN} ${WHY}`)
      expect(textOf(entries[0]!)).not.toContain('Compact now')
      // It leads there once, and takes no focus afterwards.
      act(() => (document.activeElement as HTMLElement).blur())
      await change([...server.wall.sessions])
      expect(document.activeElement).toBe(document.body)
    })

  test.each<View>(['grid', 'paper', 'needs-me', 'project', 'team'])('%s: its place is there before it comes, and after it has gone', async (view) => {
    three(at(1_000_000))
    await show(view)
    const place = () => screen.getByRole('main').querySelectorAll('.subhead').length
    expect([warning(), place()]).toEqual([null, 1])
    await change([session('a', 'mini', at(400_000)), session('b', 'mini', at(400_000)), session('c', 'mini', at(1_000_000))])
    expect([textOf(warning()!), place()]).toEqual([`${SIGN} 2 sessions compact early`, 1])
    await change([session('a', 'mini', at(1_000_000))])
    expect([warning(), place()]).toEqual([null, 1])
  })

  test('by the size that stands in the profile', async () => {
    three(at(1_000_000))
    server.me.compactBelow = 2_000_000 // more than the model has
    await show()
    expect(warning()).toBeNull()
    cleanup()
    server.asked = []
    three(at(400_000))
    server.wall.sessions = [server.wall.sessions[1]!]
    await show()
    expect(tile(/summary of early/).title).toContain('Claude compacts near 400k, and you want 1M')
    cleanup()
    server.asked = []
    server.me.compactBelow = 400_000
    three()
    await show()
    expect(warning()).toBeNull()
  })

  test('the small map marks it, and says it to a screen reader', async () => {
    three()
    await show('needs-me')
    const cells = [...screen.getByRole('main').querySelectorAll('.cell')].filter(c => c.querySelector('.warns'))
    expect(cells.map(c => /summary of (\w+)/.exec(textOf(c))![1])).toEqual(['early'])
    expect(textOf(cells[0]!)).toContain(WHY)
  })

  const panel = () => screen.getByRole('dialog')
  const advice = (name = 'Claude compacts early') => within(panel()).queryByRole('group', { name })
  const LATER = 'For all that start later, in settings.json of its Claude folder: "autoCompactWindow": 1000000 Copy the line'
    + ' A size that /autocompact has saved for one model, in "modelSettings", wins over it.'
  const SAY = 'Which size you want, you can say in your profile .'

  test('the panel says what to do, and each line can be copied', async () => {
    three({ ...at(400_000), state: 'done' })
    await show()
    await user.click(tile(/summary of early/))
    expect(textOf(advice()!)).toBe([`${SIGN} ${WHY}`, 'In that session: /autocompact 1000000 Copy the command', LATER, SAY].join(' '))
    await user.click(within(panel()).getByRole('button', { name: 'Copy the command' }))
    expect(await navigator.clipboard.readText()).toBe('/autocompact 1000000')
    await user.click(within(panel()).getByRole('button', { name: 'Copy the line' }))
    expect(await navigator.clipboard.readText()).toBe('"autoCompactWindow": 1000000')
    expect(textOf(panel())).toContain('Context 10% 40k of 400k, Claude compacts near 400k')
  })

  test('of one that works it says that the command can wait', async () => {
    three()
    await show()
    await user.click(tile(/summary of early/))
    expect(textOf(advice()!)).toContain('In that session: Press Esc first to have it at once, then tell it to go on. Else Claude may take it only at the end of its turn. /autocompact 1000000 Copy the command For all')
  })

  test('where the settings have the size already, it names no line for them', async () => {
    three(at(400_000, { compactSet: 1_000_000 }))
    await show()
    await user.click(tile(/summary of early/))
    expect(textOf(advice()!)).toContain('Claude compacts near 400k, and 1M is set')
    expect(textOf(advice()!)).toContain('Its settings already say 1M. It was started before that, or with another size (--autocompact, --settings), or your organization sets one.')
    expect(textOf(advice()!)).not.toMatch(/autoCompactWindow|modelSettings/)
  })

  test('but where that is less than its person wants, it names both', async () => {
    three(at(400_000, { compactSet: 500_000 }))
    server.me.compactBelow = 1_000_000
    await show()
    await user.click(tile(/summary of early/))
    expect(textOf(advice()!)).toContain('Its settings already say 500k. It was started before that,')
    expect(textOf(advice()!)).toContain('"autoCompactWindow": 1000000')
  })

  test('where the size is the one in the profile, it leads there', async () => {
    three()
    server.me.compactBelow = 2_000_000 // more than the model has
    await show()
    await user.click(tile(/summary of early/))
    expect(textOf(advice()!)).toContain('and you want 1M')
    expect(textOf(advice()!)).toContain('You want at least 2M: change that in your profile .')
    await user.click(within(panel()).getByRole('link', { name: 'profile' }))
    expect(location.pathname).toBe('/profile')
  })

  test('the panel of one in a container names the folder of its group, and that of another says nothing of it', async () => {
    three({ ...at(400_000), container: { name: 'orchard-48213' } })
    await show()
    await user.click(tile(/summary of early/))
    expect(textOf(panel())).toContain("in settings.json of the group's Claude folder:")
    await user.keyboard('{Escape}')
    await user.click(tile(/summary of good/))
    expect(advice()).toBeNull()
    expect(textOf(panel())).toContain('Claude compacts near 1M')
  })

  test('the panel says first that a conversation that rests is compacted too, and how to switch that off', async () => {
    three({ ...at(400_000, { tokensIn: 250_000 }), state: 'done' })
    await show()
    await user.click(tile(/summary of early/))
    expect(textOf(advice('Compaction at rest')!)).toBe('Claude also compacts a conversation that rests for about an hour. For this session: /config , the row Idle compaction . It applies right away.'
      + ' For all that start later, in settings.json of its Claude folder: "idleCompaction": false Copy the setting')
    await user.click(within(panel()).getByRole('button', { name: 'Copy the setting' }))
    expect(await navigator.clipboard.readText()).toBe('"idleCompaction": false')
    // That one comes within the hour, and the early size later.
    expect(within(panel()).getAllByRole('group').map(g => g.getAttribute('aria-label'))).toEqual(['Compaction at rest', 'Claude compacts early'])
    expect(textOf(panel()).indexOf('rests for about')).toBeLessThan(textOf(panel()).indexOf('Where Machine'))
    await user.keyboard('{Escape}')
    await user.click(tile(/summary of good/))
    expect(advice('Compaction at rest')).toBeNull()
  })

  test('the way from the warning takes the first that is warned of, and sorts anew at once', async () => {
    three(at(1_000_000))
    server.me.list = 'context'
    await show()
    const keys = () => within(region('Context')).getAllByRole('button').map(b => /ORCH-\d/.exec(textOf(b))![0])
    act(() => within(region('Context')).getAllByRole('button')[0]!.click()) // the order holds for 5 seconds now
    await user.keyboard('{Escape}')
    const sessions = server.wall.sessions.map(s => s.id === 'early' ? { ...s, details: at(400_000).details! } : s)
    await change(sessions)
    expect(keys()).toEqual(['ORCH-3', 'ORCH-2', 'ORCH-1'])
    act(() => warning()!.click())
    expect(keys()[0]).toBe('ORCH-2')
    expect(textOf(document.activeElement!)).toContain('ORCH-2')
  })

  test('a screen reader and the title of the page say it when it comes, and the title lets go', async () => {
    three(at(1_000_000))
    await show()
    const said = () => textOf(screen.getByRole('main').querySelector('[aria-live=polite]')!)
    expect([said(), document.title]).toEqual(['', 'Watchbill'])
    await change([session('a', 'mini', at(400_000)), session('b', 'mini', at(400_000)), session('c', 'mini', at(1_000_000))])
    expect([said(), document.title]).toEqual(['Warning: 2 sessions compact early', `${SIGN} 2 · Watchbill`])
    await user.click(screen.getByRole('link', { name: 'Keys' }))
    expect(document.title).toBe('Watchbill')
  })

  test('a wall in the background asks every 5 minutes, so that the title of its tab is true', async () => {
    three(at(1_000_000))
    await show()
    await shown('hidden')
    const n = walls()
    three()
    await pass(299_000)
    expect([walls(), document.title]).toEqual([n, 'Watchbill'])
    await pass(2000)
    expect([walls(), document.title]).toEqual([n + 1, `${SIGN} 1 · Watchbill`])
    server.down = true
    await pass(300_000)
    server.down = false
    three(at(1_000_000))
    await pass(300_000)
    expect([walls(), document.title]).toEqual([n + 3, 'Watchbill'])
  })

  test('what it asks there says that nobody looks, and where the sign-in has ended it stays until somebody does', async () => {
    three()
    await show()
    await Stream.last.open()
    expect(server.unseen).toEqual([])
    await shown('hidden')
    await pass(300_000)
    expect(server.unseen.toSorted()).toEqual(['/me', '/wall'])
    server.status = 401
    await pass(600_000)
    expect(location.pathname).toBe('/')
    expect(document.title).toBe('Signed out · Watchbill')
    region('mini')
    server.status = 200 // they signed in again in another tab
    await pass(300_000)
    expect(document.title).toBe(`${SIGN} 1 · Watchbill`)
    server.status = 401
    await pass(300_000)
    server.unseen = []
    await shown('visible')
    await waitFor(() => expect(location.pathname).toBe('/signin'))
    expect(server.unseen).toEqual([])
  })

  // One that says its size, and two that do not: without the status line, and with one that does not know it.
  const unsized = (startedAt = before(60)) => Object.assign(server.wall, {
    sessions: [
      session('good', 'mini', at(1_000_000)), session('bare', 'mini', { ...on('orchard', 'ORCH-2', 'fix'), startedAt, details: { folder: '/x' } }),
      session('old', 'mini', { ...on('orchard', 'ORCH-3', 'fix'), startedAt, details: { contextPercent: 5, tokensIn: 50_000, model: 'Opus 5.6' } }),
    ],
  })
  const unknown = () => within(screen.getByRole('main')).queryByRole('button', { name: /size of compaction not known$/ })

  test.each<[View, View]>([['grid', 'grid'], ['paper', 'grid'], ['needs-me', 'needs-me'], ['project', 'grid'], ['team', 'grid']])(
    '%s: where nobody knows the size it says so quietly, and leads there', async (view, leads) => {
      unsized()
      await show(view)
      expect([textOf(unknown()!), warning()]).toEqual(['2 sessions: size of compaction not known', null])
      if (view !== 'needs-me') {
        const foot = (text: RegExp) => textOf(tile(text).querySelector('.foot')!)
        expect([foot(/summary of bare/), foot(/summary of old/), foot(/summary of good/)])
          .toEqual(['compaction not known', '5% Opus 5.6 compaction not known', '10% Opus 5.6 · high'])
        expect(tile(/summary of bare/).title.split('\n').at(-1)).toBe('Size of compaction not known')
      }
      await user.click(unknown()!)
      expect([server.me.view, server.me.list]).toEqual([leads, 'context'])
      const entries = within(region('Context')).getAllByRole('button')
      expect(entries.map(b => /ORCH-\d/.exec(textOf(b))![0])).toEqual(['ORCH-1', 'ORCH-3', 'ORCH-2'])
      expect(document.activeElement).toBe(entries[1])
      expect(textOf(entries[2]!)).toContain('ORCH-2 · fix Size of compaction not known')
      expect(textOf(region('Context'))).toContain("1 session tells no context: it needs Shipwright's status line")
    })

  test('the panel says what tells the size', async () => {
    unsized()
    await show()
    await user.click(tile(/summary of bare/))
    expect(textOf(advice('Size of compaction')!)).toBe("Nobody knows here near which size Claude compacts. In that session, /autocompact without a size shows it at once. Shipwright's status line says it here. This command of Shipwright's plugin workflows-core puts it in: /workflows-core:statusline Copy the command It takes Claude Code 2.1.336 or a newer one.")
    await user.keyboard('{Escape}')
    await user.click(tile(/summary of good/))
    expect(advice('Size of compaction')).toBeNull()
  })

  test('one that was just compacted says it with its next answer', async () => {
    unsized()
    server.wall.sessions[2]!.details = { model: 'Opus 5.6', contextWindow: 1_000_000, tokensIn: 0 }
    server.me.list = 'context'
    await show()
    expect(textOf(unknown()!)).toBe('1 session: size of compaction not known')
    expect(textOf(tile(/summary of old/).querySelector('.foot')!)).toBe('Opus 5.6')
    expect(textOf(region('Context'))).toContain("1 session tells no context: it needs Shipwright's status line. 1 session tells it with its next answer.")
    await user.click(tile(/summary of old/))
    expect(advice('Size of compaction')).toBeNull()
    expect(textOf(panel())).toContain('Context and limits It says its size with its next answer.')
  })

  test('where the profile has a size, it has the place of the warning, but not beside one', async () => {
    unsized()
    server.me.compactBelow = 1_000_000
    await show()
    expect(unknown()!.classList.contains('wanted')).toBe(true)
    await change([...server.wall.sessions, session('early', 'mini', at(400_000))])
    expect([unknown()!.classList.contains('wanted'), warning() !== null]).toEqual([false, true])
  })

  test('nothing of it where no session says a size, or before the first answer', async () => {
    unsized(before(1))
    await show()
    expect(unknown()).toBeNull()
    server.wall.now = before(-1) // a minute later
    await change([...server.wall.sessions])
    expect(unknown()).not.toBeNull()
    await change(server.wall.sessions.slice(1))
    expect([unknown(), screen.getByRole('main').querySelector('.unsized')]).toEqual([null, null])
  })

  test.each<View>(['grid', 'project', 'team'])("%s: where the server is not told the details there is no place for it", async (view) => {
    for (const s of server.wall.sessions) delete s.details
    await show(view)
    expect(screen.getByRole('main').querySelector('.subhead')).toBeNull()
  })
})

describe('the subscriptions', () => {
  const MAX = '5c1e9a0b7d42f386'
  const limits = (five: number, seven: number) => [
    { name: '5h', window: '5h' as const, percent: five, resetsAt: before(-140) },
    { name: '7d', window: '7d' as const, percent: seven, resetsAt: before(-4000) },
  ]
  const month = (spent: number, budget: number) =>
    ({ name: 'usage', window: 'month' as const, percent: spent / budget * 100, spent, budget })
  const max: Details = { accountId: MAX, account: 'Marko', plan: 'Max', limits: limits(62, 81), limitsAt: before(1) }
  const team: Details = { accountId: '00ff9a0b7d42f386', organization: 'Orchard Ltd', plan: 'Team', limits: limits(5, 6), limitsAt: before(25) }
  const seat: Details = { accountId: '77ff9a0b7d42f386', organization: 'Bookstore Ltd', plan: 'Enterprise' }
  const sessions = (...details: (Details | undefined)[]) => Object.assign(server.wall, {
    sessions: details.map((d, i) => session(`s${i}`, i % 2 ? 'mini' : 'macbook', { ...at(1, 1, `P${i}`), ...(d && { details: d }) })),
  })
  const strip = () => screen.queryByRole('region', { name: 'Subscriptions' })
  const cards = () => [...strip()!.querySelectorAll('.sub:not(.gone)')].map(c => textOf(c))
  const head = () => textOf(strip()!.querySelector('.subhead')!)
  const pick = (name: RegExp) => within(strip()!).getByRole('button', { name })
  const dimmed = () => [...new Set([...screen.getByRole('main').querySelectorAll('.dim')].map(b => /summary of (\w+)/.exec(textOf(b))![1]))].sort()
  beforeEach(() => vi.stubEnv('TZ', 'UTC'))
  afterEach(() => vi.unstubAllEnvs())

  test.each<View>(['grid', 'paper', 'needs-me'])('%s: a card for each, with its limits in words, above the wall', async (view) => {
    sessions(max, team, max, { ...seat, limits: [month(425, 1000)], limitsAt: before(1) }, undefined)
    await show(view)
    expect(cards()).toEqual([
      'Bookstore Ltd Enterprise + Room left 1 session, 1 works $425 of $1,000 monthly',
      'Marko Max – Filling up 2 sessions, 2 work · nearest to its limit 5 hours 62% , starts again 14:20 7 days 81% , starts again Sun 06:40',
      'Orchard Ltd Team + Room left 1 session, 1 works · as of 25 min ago 5 hours 5% , starts again 14:20 7 days 6% , starts again Sun 06:40',
    ])
    expect(head()).toBe('Subscriptions')
    const main = screen.getByRole('main')
    expect(main.innerHTML.indexOf('class="subs')).toBeLessThan(main.innerHTML.search(/class="(matrix|cards|qwrap)/))
    expect([...strip()!.querySelectorAll('.limit')].map(e => /good|warn|crit/.exec(e.className)![0])).toEqual(['good', 'good', 'warn', 'good', 'good'])
  })

  test.each<View>(['project', 'team'])('%s: not there', async (view) => {
    sessions(max)
    await show(view)
    expect(strip()).toBeNull()
  })

  test('pressed, a card dims the sessions of the others, in each of the three views, and moves none', async () => {
    sessions(max, team, max, team)
    server.wall.sessions[1]!.state = 'needs-you'
    await show()
    expect(pick(/Marko/).getAttribute('aria-pressed')).toBe('false')
    await user.click(pick(/Marko/))
    expect([pick(/Marko/), pick(/Orchard/)].map(b => b.getAttribute('aria-pressed'))).toEqual(['true', 'false'])
    expect(dimmed()).toEqual(['s1', 's3']) // the style never lets s1 fade, which needs its person
    await user.click(screen.getByRole('button', { name: 'Paper drawing' }))
    expect(dimmed()).toEqual(['s1', 's3'])
    await user.click(screen.getByRole('button', { name: 'Who needs me first' }))
    expect(dimmed()).toEqual(['s1', 's3'])
    await user.click(pick(/Orchard/))
    expect(dimmed()).toEqual(['s0', 's2'])
    await user.click(pick(/Orchard/))
    expect(dimmed()).toEqual([])
    // One whose last session has gone lets go.
    await user.click(pick(/Orchard/))
    server.wall = { ...server.wall, sessions: server.wall.sessions.filter(s => s.details !== team) }
    await Stream.last.tell('change')
    await pass(1000)
    expect(dimmed()).toEqual([])
    expect(server.asked.filter(line => line.startsWith('PUT')).every(line => line.includes('view'))).toBe(true) // nothing of it is stored
  })

  const DOCS = 'https://github.com/ihudak/shipwright/blob/main/plugins/workflows-core/docs/commands/statusline.md'
  test('without any limit it says where they come from, but not of another way of paying', async () => {
    sessions({ ...max, limits: undefined }, team, seat, { account: 'Bedrock' })
    await show()
    const whole = "Limits come with Shipwright's status line, the budget of an Enterprise seat with WORKFLOWS_STATUSLINE_PLAN_USAGE=1"
    // The style shows one of the two, and the whole is in the title.
    const said = whole.replace('line,', 'line ,') // the end of a link
    const hint = `${said} Limits: how to get them`
    expect(cards()).toEqual([
      'Bedrock ? Limits not known 1 session, 1 works',
      `Bookstore Ltd Enterprise ? Limits not known 1 session, 1 works ${hint}`,
      `Marko Max ? Limits not known 1 session, 1 works ${hint}`,
      expect.stringContaining('Orchard Ltd Team + Room left'),
    ])
    expect(strip()!.querySelector<HTMLElement>('.limits p')!.title).toBe(whole)
    expect(new Set(within(strip()!).getAllByRole('link').map(a => a.getAttribute('href')))).toEqual(new Set([DOCS]))
    for (const [name, told] of [[/summary of s2/, true], [/summary of s1/, false], [/summary of s3/, false]] as const) {
      await user.click(tile(name))
      expect(textOf(screen.getByRole('dialog')).includes(said), String(name)).toBe(told)
      await user.keyboard('{Escape}')
    }
  })

  test('sessions of which neither account nor limits are known have no card, and a word at the head', async () => {
    sessions(max, { folder: '/x' })
    await show()
    expect([head(), cards().length]).toEqual(['Subscriptions 1 session: account not known', 1])
    cleanup()
    sessions({ folder: '/x' }, { folder: '/x' })
    await show()
    expect([head(), cards()]).toEqual(['Subscriptions 2 sessions: account not known', [expect.stringContaining("Limits come with Shipwright's status line")]])
  })

  // What a change of the wall does to the strip.
  const change = async (...details: Details[]) => {
    server.wall = { ...server.wall, sessions: server.wall.sessions.map((s, i) => ({ ...s, details: details[i]! })) }
    await Stream.last.tell('change')
    await pass(1000)
  }
  const later = (minutes: number): Details => ({ limits: limits(10, 20).map(l => ({ ...l, resetsAt: before(-minutes) })), limitsAt: before(1) })

  test('the place of a card that goes stays, until the page is out of sight', async () => {
    const places = () => strip()!.querySelectorAll('.sub').length
    sessions(max, later(3), { folder: '/x' })
    await show()
    expect([cards().length, places()]).toEqual([2, 2])
    server.wall.now = before(-4) // its end passes
    await change(max, later(3), { folder: '/x' })
    expect([head(), cards().length, places()]).toEqual(['Subscriptions 2 sessions: account not known', 1, 2])
    await change(max, later(300), { folder: '/x' }) // one that comes takes it
    expect([cards().length, places()]).toEqual([2, 2])
    await change(max, max, max)
    expect([cards().length, places()]).toEqual([1, 2])
    await shown('hidden')
    await shown('visible')
    expect([cards().length, places()]).toEqual([1, 1])
  })

  test('a pressed card holds while its account gets a name, its end shifts, and sessions come and go', async () => {
    sessions(later(300), later(300), max)
    await show()
    const button = () => within(strip()!).getAllByRole('button', { pressed: true })
    await user.click(pick(/Another/))
    const pressed = button()[0]!
    const holds = (name: string) => {
      expect(button()).toEqual([pressed]) // the same one, and it keeps its focus
      expect([textOf(pressed), document.activeElement === pressed]).toEqual([name, true])
      expect(dimmed()).toEqual(['s2'])
    }
    await change(later(299.9), later(299.9), max)
    holds('Another account')
    await change({ ...team, ...later(299.9) }, later(299.9), max)
    holds('Orchard Ltd')
    await change({ ...team, ...later(900) }, { ...team, ...later(900) }, max)
    holds('Orchard Ltd')
    await user.click(pressed)
    expect(within(strip()!).queryAllByRole('button', { pressed: true })).toEqual([])
  })

  test('each limit that was read long ago says when, and the card where all of them were', async () => {
    const old = { ...max, limits: limits(62, 81).slice(1), limitsAt: before(25) }
    sessions({ ...max, limits: limits(62, 81).slice(0, 1) }, old, team)
    await show()
    expect(cards()[0]).toContain('2 sessions, 2 work · 7 days as of 25 min ago · nearest to its limit')
    expect(cards()[1]).toContain('1 session, 1 works · as of 25 min ago 5 hours')
    expect(strip()!.querySelector<HTMLElement>('.limits')!.title).toBe('5 hours 62%, starts again 14:20\n7 days 81%, starts again Sun 06:40, as of 25 min ago')
  })

  test('two cards that read the same say what tells them apart', async () => {
    const ana = { account: 'Ana', plan: 'Max' }
    sessions({ ...ana, ...later(300) }, { ...ana, ...later(4500) }, max)
    await show()
    expect(cards()[0]).toContain('Ana Max + Room left seven days end 17:00 · 1 session, 1 works')
    expect(cards()[1]).toContain('Ana Max + Room left seven days end Sun 15:00 · 1 session, 1 works')
  })

  test('one whose name is not known says when it comes', async () => {
    sessions({ limits: limits(10, 20), limitsAt: before(1) }, max)
    server.wall.sessions[1]!.details = { ...max, limits: limits(62, 81).map(l => ({ ...l, resetsAt: before(-900) })) }
    await show()
    expect(cards()[1]).toContain('Another account + Room left 1 session, 1 works · Its name comes with the next session that you start on it')
  })

  test('with many limits four bars stand there, the last one being the fullest of the rest', async () => {
    const week = (model: string, percent: number) => ({ name: 'week', window: '7d' as const, model, percent, resetsAt: before(-4000) })
    sessions({ ...max, limits: [...limits(1, 2), week('Opus', 30), week('Sonnet', 91), month(5, 100)] })
    await show()
    const bars = [...strip()!.querySelectorAll<HTMLElement>('.limit')]
    expect(bars.map(b => textOf(b))).toEqual([
      '5 hours 1% , starts again 14:20', '7 days 2% , starts again Sun 06:40', '$5 of $100 monthly',
      '7 days, Sonnet 91% , starts again Sun 06:40',
    ])
    expect(strip()!.querySelector<HTMLElement>('.limits')!.title.split('\n')).toHaveLength(5)
  })

  test('on the server of a team, and for a colleague, nothing of it exists', async () => {
    sessions(undefined, undefined)
    server.wall.sessions.push(session('theirs', undefined, { person: ana, mine: false, details: max }))
    await show()
    expect(strip()).toBeNull()
    expect(screen.getByRole('main').outerHTML).not.toMatch(/Max|hours|class="subs/)
  })
})
