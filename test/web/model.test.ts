import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Command, Place } from '../../contract/report.ts'
import type { WallMachine, WallSession } from '../../server/wall.ts'
import { clashes } from '../../web/model/clash.ts'
import { goHereNext } from '../../web/model/next.ts'
import { breaksOf, inOrder, layOut, partOf, placeName, shortFolder, withoutMachine } from '../../web/model/place.ts'
import { ownProjects, teamProjects } from '../../web/model/project.ts'
import { freeOf, size } from '../../web/model/size.ts'
import { ago, agoInWords, again, clockAhead, lasting, serverTime, until, when } from '../../web/model/time.ts'

const NOW = Date.parse('2026-12-31T12:00:00.000Z')
const iso = (seconds: number) => new Date(NOW + seconds * 1000).toISOString() // seconds from now
const now = iso(0)

const machine = (id: string): WallMachine => ({
  id, name: id, os: 'linux', arch: 'x86_64', cores: 8, memoryBytes: 16e9,
  verdict: { level: 'ok', text: 'Fine' }, signal: 'live', lastSeen: now,
})
const m = machine('workstation')

let count = 0
const session = (over: Partial<WallSession> = {}): WallSession => ({
  id: `s${String(++count).padStart(3, '0')}`, person: { id: 'me', name: 'Ana' }, mine: true, state: 'working',
  since: iso(-60), startedAt: iso(-600), lastSeen: now, summary: '', machine: m.id, canDismiss: false, ...over,
})
const at = (screen: number, desktop: number, order: string, over: Partial<WallSession> = {}) =>
  session({ place: { screen, desktop, order } satisfies Place, ...over })
const orders = (sessions: WallSession[] | undefined) => sessions!.map(s => s.place!.order)
const columnsOf = (l: ReturnType<typeof layOut>) => l.columns.map(c => [c.screen, c.desktop])

describe('layOut', () => {
  test('the rest of the name only sorts', () => {
    const l = layOut([m], [at(1, 1, 'P10 x'), at(1, 1, 'P2 y'), at(1, 1, 'P1 b'), at(1, 1, 'P1 a'), at(1, 1, '')])
    expect(orders(l.rows[0]!.desktops[0])).toEqual(['', 'P1 a', 'P1 b', 'P2 y', 'P10 x'])
  })

  test('upper and lower case count the same', () => {
    const early = at(1, 1, 'P1 a', { startedAt: iso(-200) })
    const late = at(1, 1, 'p1 A', { startedAt: iso(-100) })
    expect(layOut([m], [late, early]).rows[0]!.desktops[0]).toEqual([early, late])
  })

  test('the same name twice: the session that started first comes first', () => {
    const late = at(1, 1, 'P1', { startedAt: iso(-100) })
    const early = at(1, 1, 'P1', { startedAt: iso(-200) })
    expect(layOut([m], [late, early]).rows[0]!.desktops[0]).toEqual([early, late])
  })

  test('the same name and start: by id, whatever the state', () => {
    const b = at(1, 1, 'P1', { id: 'b', state: 'needs-you' })
    const a = at(1, 1, 'P1', { id: 'a', state: 'done' })
    expect(layOut([m], [b, a]).rows[0]!.desktops[0]).toEqual([a, b])
  })

  test('no places at all: no columns, everything loose, by start', () => {
    const s1 = session({ startedAt: iso(-200), state: 'done' })
    const s2 = session({ startedAt: iso(-100), state: 'needs-you' })
    expect(layOut([m], [s2, s1])).toEqual({ columns: [], rows: [{ machine: m, screens: [], desktops: [], shown: [], loose: [s1, s2] }] })
  })

  test('two machines share the columns, with those between on each screen', () => {
    const mini = machine('mini')
    const one = at(1, 1, '')
    const four = at(1, 4, '', { machine: mini.id })
    const other = at(3, 2, '', { machine: mini.id })
    const l = layOut([m, mini], [other, four, one])
    expect(columnsOf(l)).toEqual([[1, 1], [1, 2], [1, 3], [1, 4], [3, 2]])
    expect(l.rows.map(r => r.machine)).toEqual([m, mini])
    expect(l.rows[0]!.desktops).toEqual([[one], [], [], [], []])
    expect(l.rows[1]!.desktops).toEqual([[], [], [], [four], [other]])
  })

  test('a column is as wide as its fullest desktop, 1.1 at least', () => {
    const mini = machine('mini')
    const l = layOut([m, mini], [at(1, 1, 'a'), at(1, 1, 'b', { machine: mini.id }),
      at(1, 1, 'c', { machine: mini.id }), at(1, 1, 'd', { machine: mini.id }), at(1, 2, 'a')])
    expect(l.columns.map(c => c.width)).toEqual([3, 1.1])
  })

  test('placed and not placed stand apart, and a machine without sessions has its row', () => {
    const mini = machine('mini')
    const placed = at(1, 1, '')
    const loose = session()
    const l = layOut([m, mini], [loose, placed])
    expect(l.rows).toEqual([
      { machine: m, screens: [1], desktops: [[placed]], shown: [true], loose: [loose] },
      { machine: mini, screens: [], desktops: [[]], shown: [false], loose: [] },
    ])
  })

  test("only one's own sessions on the machines given", () => {
    const l = layOut([m], [at(1, 1, '', { mine: false }), at(2, 1, '', { machine: 'gone' }),
      at(2, 2, '', { machine: undefined }), session({ mine: false })])
    expect(l).toEqual({ columns: [], rows: [{ machine: m, screens: [], desktops: [], shown: [], loose: [] }] })
  })
})

describe('the breaks between the desktops of a screen', () => {
  // For each break, the desktops that have to fit beside each other, or it breaks there.
  const between = (n: number) => {
    const names = Array.from({ length: n }, (_, i) => i + 1)
    return breaksOf(names.map(width => ({ width }))).map(b => b.map(d => d.width).join(' '))
  }
  test('one desktop has none, and two go below each other where the two do not fit', () => {
    expect([between(0), between(1), between(2)]).toEqual([[], [], ['1 2']])
  })
  test('four become two and two, and never three and one', () => {
    expect(between(4)).toEqual(['1 2', '1 2 3 4', '3 4'])
  })
  test('eight become four and four; what is over stands last', () => {
    expect(between(8)).toEqual(['1 2', '1 2 3 4', '3 4', '1 2 3 4 5 6 7 8', '5 6', '5 6 7 8', '7 8'])
    expect(between(3)).toEqual(['1 2', '1 2 3'])
    expect(between(5)).toEqual(['1 2', '1 2 3 4', '3 4', '1 2 3 4 5'])
  })
})

describe('sizes', () => {
  const GB = 2 ** 30
  test.each<[number, string]>([
    [125.4 * GB, '125 GB'], [7.68 * GB, '7.7 GB'], [9.97 * GB, '10 GB'], [931 * GB, '931 GB'], [8 * GB, '8 GB'],
    [1.82 * 1024 * GB, '1.8 TB'], [1024 * GB, '1 TB'], [0, '0 GB'],
  ])('%d bytes are %s', (bytes, said) => expect(size(bytes)).toBe(said))

  test.each<[number, number, string]>([
    [125 * GB, 22, '98 of 125 GB free'],
    [1.82 * 1024 * GB, 12, '1.6 of 1.8 TB free'],
    [931 * GB, 12, '819 of 931 GB free'],
    // Both in the unit of the whole.
    [1.82 * 1024 * GB, 97, '0.05 of 1.8 TB free'],
    [1024 * GB, 1, '0.99 of 1 TB free'],
    [1023 * GB, 1, '1013 of 1023 GB free'],
    [1.82 * 1024 * GB, 68, '0.58 of 1.8 TB free'],
    [16 * GB, 97, '0.48 of 16 GB free'],
    [16 * GB, 100, '0 of 16 GB free'],
  ])('%d bytes that are full by %d %%: %s', (total, percent, said) => expect(freeOf(total, percent)).toBe(said))
})

describe('until when', () => {
  afterEach(() => vi.unstubAllEnvs())
  // In the time zone of the person who looks, and with the day where it is another one there.
  test.each<[string, string, string]>([
    ['UTC', '2026-12-31T21:00:00Z', '21:00'],
    ['Europe/Berlin', '2026-12-31T21:00:00Z', '22:00'],
    ['Europe/Berlin', '2026-12-31T23:30:00Z', '1 Jan, 00:30'],
    ['America/New_York', '2026-12-31T23:30:00Z', '18:30'],
    ['UTC', '2027-01-04T09:05:00Z', '4 Jan, 09:05'],
  ])('in %s, %s is %s', (zone, at, said) => {
    vi.stubEnv('TZ', zone)
    expect(until(at, now)).toBe(said)
  })
})

describe('when something starts again', () => {
  afterEach(() => vi.unstubAllEnvs())
  test.each<[string, string, string]>([
    ['UTC', '2026-12-31T14:20:00Z', '14:20'],
    ['Europe/Berlin', '2026-12-31T23:30:00Z', 'Fri 00:30'], // tomorrow there
    ['UTC', '2027-01-06T09:00:00Z', 'Wed 09:00'],
    ['UTC', '2027-01-07T12:00:00Z', '7 Jan'], // a week ahead, the day of the week would be today's
    ['UTC', '2027-02-01T00:00:00Z', '1 Feb'],
    ['UTC', '2026-12-30T22:00:00Z', 'Wed 22:00'], // and where it has passed
    // Within a week, and on a day of today's name.
    ['UTC', '2027-01-07T02:13:00Z', 'Thu 7 Jan, 02:13'],
    ['UTC', '2026-12-24T13:00:00Z', 'Thu 24 Dec, 13:00'],
  ])('in %s, %s is %s', (zone, at, said) => {
    vi.stubEnv('TZ', zone)
    expect(again(at, now)).toBe(said)
  })
})

describe('places', () => {
  test.each<[string, number | undefined, string]>([
    ['P1 fix the login', 1, 'S1D2P1'],
    ['p12', 12, 'S1D2P12'],
    [' P3', 3, 'S1D2P3'],
    ['', undefined, 'S1D2'],
    ['fix the login', undefined, 'S1D2'],
    ['P1a', undefined, 'S1D2'],
    ['Paint it', undefined, 'S1D2'],
    ['fix P1', undefined, 'S1D2'],
  ])('the part of "%s" is %s', (order, part, name) => {
    const place = { screen: 1, desktop: 2, order }
    expect([partOf(place), placeName(place)]).toEqual([part, name])
  })

  test('own sessions of no machine that the wall knows, by start', () => {
    const late = session({ machine: undefined, startedAt: iso(-100) })
    const early = session({ machine: 'gone', startedAt: iso(-200) })
    const others = session({ machine: undefined, mine: false })
    expect(withoutMachine([m], [late, others, session(), early])).toEqual([early, late])
  })

  test('in order: machine by machine, from left to right, then not placed, then without a machine', () => {
    const mini = machine('mini')
    const [none, onMini, loose, two, one] = [
      session({ machine: undefined }), at(1, 1, '', { machine: mini.id }), session(), at(1, 2, 'P1'), at(1, 1, 'P2')]
    expect(inOrder([m, mini], [none, onMini, loose, two, one])).toEqual([one, two, loose, onMini, none])
  })

  test.each([
    ['/home/ana/dev/lantern', '~/dev/lantern'], ['/Users/ana', '~'], ['/root/x', '~/x'],
    ['/srv/home/ana/x', '/srv/home/ana/x'], ['/rootless', '/rootless'], ['C:\\dev', 'C:\\dev'],
  ])('the folder %s is short as %s', (folder, short) => expect(shortFolder(folder)).toBe(short))
})

describe('projects', () => {
  const projects = [{ id: 'b', name: 'Bookstore', servers: ['https://a.example.com'] }, { id: 'l', name: 'Lantern' },
    { id: 'o', name: 'Orchard' }]
  const ids = (list: { id?: string; sessions: WallSession[] }[]) => list.map(p => [p.id, p.sessions.map(s => s.id)])

  test("one's own, in the wall's order, no project last, none without sessions", () => {
    const [free, inOrchard, inBookstore, others] = [
      session(), session({ project: 'o' }), session({ project: 'b' }), session({ project: 'l', mine: false })]
    const wall = { now, machines: [m], projects, sessions: [free, inOrchard, inBookstore, others] }
    expect(ownProjects(wall)).toEqual([
      { ...projects[0], sessions: [inBookstore] },
      { ...projects[2], sessions: [inOrchard] },
      { name: 'No project', sessions: [free] },
    ])
  })

  test("the team's: everybody's, one's own first, then by person and start", () => {
    const of = (id: string, name: string, seconds: number, over: Partial<WallSession> = {}) =>
      session({ id, project: 'o', mine: false, person: { id: name, name }, startedAt: iso(seconds), ...over })
    const sessions = [
      of('marko', 'Marko', -900), of('ana-late', 'Ana', -100), of('mine', 'Zoe', -50, { mine: true }),
      of('ana-early', 'Ana', -500), session({ id: 'free' }),
    ]
    expect(ids(teamProjects({ now, machines: [m], projects, sessions })))
      .toEqual([['o', ['mine', 'ana-early', 'ana-late', 'marko']]])
  })
})

test('go here next: needs you, stopped, done, the longest wait first', () => {
  const waiting = (id: string, state: WallSession['state'], minutes: number, over: Partial<WallSession> = {}) =>
    session({ id, state, since: iso(-60 * minutes), ...over })
  const all = [
    waiting('done-15m', 'done', 15),
    waiting('needs-3m', 'needs-you', 3),
    waiting('working', 'working', 90),
    waiting('stopped-37m', 'stopped', 37),
    waiting('grey', 'no-signal', 90),
    waiting('others', 'needs-you', 90, { mine: false }),
    waiting('done-1h', 'done', 60),
    waiting('needs-26m', 'needs-you', 26),
  ]
  expect(goHereNext(all).map(s => s.id)).toEqual(['needs-26m', 'needs-3m', 'stopped-37m', 'done-1h', 'done-15m'])
  expect(all[0]!.id).toBe('done-15m')
})

test('go here next: a wait that begins in the future, by a clock that is wrong, sorts like any other', () => {
  const wait = (id: string, seconds: number, state: 'needs-you' | 'done' = 'needs-you') =>
    session({ id, state, since: iso(seconds) })
  const all = [wait('ahead-more', +7200), wait('done', -900, 'done'), wait('ahead', +600), wait('now', 0), wait('before', -300)]
  expect(goHereNext(all).map(s => s.id)).toEqual(['before', 'now', 'ahead', 'ahead-more', 'done'])
})

test('go here next: the same wait goes by id', () => {
  const b = session({ id: 'b', state: 'done' })
  const a = session({ id: 'a', state: 'done' })
  expect(goHereNext([b, a])).toEqual([a, b])
})

test('times', () => {
  const times = [-30, -720, -7_200, -200_000, +500].map(s => ago(iso(s), now))
  expect(times).toEqual(['0m', '12m', '2h', '2d', '0m'])
})

test('times are rounded down at each step', () => {
  const times = [-59, -60, -3599, -3600, -86_399, -86_400].map(s => ago(iso(s), now))
  expect(times).toEqual(['0m', '1m', '59m', '1h', '23h', '1d'])
})

test('times in words', () => {
  const times = [+500, -720, -3600, -86_400, -200_000].map(s => agoInWords(iso(s), now))
  expect(times).toEqual(['0 min', '12 min', '1 h', '1 day', '2 days'])
})

test('when something was', () => {
  expect([+500, -59, -60, -7200].map(s => when(iso(s), now))).toEqual(['just now', 'just now', '1 min ago', '2 h ago'])
})

test('how long something lasts, in two units', () => {
  const minute = 60_000
  const times = [-1, 0, 59.9, 60, 116, 1440, 1500, 4 * 1440 + 30].map(n => lasting(n * minute))
  expect(times).toEqual(['0 min', '0 min', '59 min', '1 h', '1 h 56 min', '1 day', '1 day 1 h', '4 days'])
})

describe('clashes', () => {
  const command = (name: string, seconds = -100, over: Partial<Command> = {}): Command =>
    ({ name, works: true, startedAt: iso(seconds), ...over })
  const on = (name: string, over: Partial<WallSession> = {}) => session({
    project: 'orchard', epic: { key: 'ORCH-010-03' }, command: command('design'),
    person: { id: name.toLowerCase(), name }, mine: false, ...over,
  })
  const mine = (over: Partial<WallSession> = {}) => on('Ana', { mine: true, command: command('fix'), ...over })

  test('two people on one Epic, the viewer first and named you', () => {
    // By name Ana would stand first: the viewer is Marko.
    const viewer = on('Marko', { mine: true, command: command('fix') })
    const list = [on('Ana', { epic: { key: 'orch-010-03' } }), viewer]
    expect(clashes(list)).toEqual([{
      epic: 'orch-010-03', project: 'orchard',
      people: [{ name: 'you', command: 'fix' }, { name: 'Ana', command: 'design' }],
    }])
  })

  test('two people of the same name are two', () => {
    const list = [on('Marko'), on('Marko', { person: { id: 'other-marko', name: 'Marko' } })]
    expect(clashes(list)[0]!.people.map(p => p.name)).toEqual(['Marko', 'Marko'])
  })

  test('the others stand by name', () => {
    expect(clashes([on('Marko'), on('Ana')])[0]!.people.map(p => p.name)).toEqual(['Ana', 'Marko'])
  })

  test('each person once, with the command that started last', () => {
    const list = [mine({ command: command('fix', -50) }), mine({ command: command('specify', -500) }), on('Marko')]
    expect(clashes(list)[0]!.people).toEqual([{ name: 'you', command: 'fix' }, { name: 'Marko', command: 'design' }])
    expect(clashes([...list].reverse())[0]!.people[0]).toEqual({ name: 'you', command: 'fix' })
  })

  test('one person alone is no clash', () => {
    expect(clashes([mine(), mine()])).toEqual([])
  })

  test.each<[string, Partial<WallSession>]>([
    ['ended', { command: command('design', -100, { endedAt: now }) }],
    ['that does not work on it', { command: command('status', -100, { works: false }) }],
    ['without a command', { command: undefined }],
    ['without a signal', { state: 'no-signal' }],
    ['stopped', { state: 'stopped' }],
    ['in another project', { project: 'bookstore' }],
    ['without a project', { project: undefined }],
    ['on another Epic', { epic: { key: 'ORCH-010-04' } }],
    ['without an Epic', { epic: undefined }],
  ])('no clash with a session %s', (_, over) => {
    expect(clashes([mine(), on('Marko', over)])).toEqual([])
  })

  test('a session that waits or is done still counts', () => {
    expect(clashes([mine({ state: 'done' }), on('Marko', { state: 'needs-you' })])).toHaveLength(1)
  })
})

describe('the screens of a machine', () => {
  test('are those on which it has a session: what is free is free of its own screens only', () => {
    const mini = machine('mini')
    const l = layOut([m, mini], [at(1, 1, 'a'), at(2, 1, 'b'), at(2, 2, 'c', { machine: mini.id })])
    expect(l.rows.map(r => r.screens)).toEqual([[1, 2], [2]])
  })

  test('of each, the desktops up to the last one that it uses itself, and what is free before that', () => {
    const mini = machine('mini')
    const l = layOut([m, mini], [at(1, 1, 'a'), at(1, 4, 'b'), at(1, 5, 'c', { machine: mini.id }), at(2, 2, 'd'), at(2, 1, 'e', { machine: mini.id })])
    expect(columnsOf(l)).toEqual([[1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [2, 1], [2, 2]])
    expect(l.rows.map(r => r.shown)).toEqual([
      [true, true, true, true, false, true, true], [true, true, true, true, true, true, false],
    ])
  })
})

describe("the server's time by the browser's clock", () => {
  const said = '2026-12-31T12:00:00.000Z'
  const hour = 3_600_000

  test.each([-5 * hour, 0, 5 * hour])('is right where that clock is off by %s ms', (off) => {
    const asked = Date.parse(said) + off
    const ahead = clockAhead(said, asked)
    expect(serverTime(ahead, asked)).toBe(said)
    expect(serverTime(ahead, asked + 2 * hour)).toBe('2026-12-31T14:00:00.000Z') // what a sleep passed counts
  })
})

test('a repository moves no session: what a session does never changes its place', () => {
  const projects = [{ id: 'orchard', name: 'Orchard' }]
  const of = (id: string, repo: string, over: Partial<WallSession> = {}) =>
    session({ id, project: 'orchard', repo, ...over })
  const theirs = { mine: false, person: { id: 'b', name: 'Marko' }, machine: undefined }
  const sessions = [
    of('web', 'bookstore-web', { startedAt: iso(-800) }), of('api', 'bookstore-api', { startedAt: iso(-700) }),
    of('theirs', 'bookstore-api', theirs),
  ]
  const wall = { now, machines: [m], projects, sessions }
  expect(teamProjects(wall)[0]!.sessions.map(s => s.id)).toEqual(['web', 'api', 'theirs'])
  expect(ownProjects(wall)[0]!.sessions.map(s => s.id)).toEqual(['web', 'api'])
})
