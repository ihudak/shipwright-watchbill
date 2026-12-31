import { describe, expect, test } from 'vitest'
import type { Command, Place } from '../../contract/report.ts'
import type { WallMachine, WallSession } from '../../server/wall.ts'
import { clashes } from '../../web/model/clash.ts'
import { goHereNext } from '../../web/model/next.ts'
import { layOut } from '../../web/model/place.ts'
import { ago } from '../../web/model/time.ts'

const NOW = Date.parse('2026-12-31T12:00:00.000Z')
const iso = (seconds: number) => new Date(NOW + seconds * 1000).toISOString() // seconds from now
const now = iso(0)

const machine = (id: string): WallMachine => ({
  id, name: id, os: 'linux', cores: 8, memoryBytes: 16e9,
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
    expect(layOut([m], [s2, s1])).toEqual({ columns: [], rows: [{ machine: m, desktops: [], loose: [s1, s2] }] })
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
      { machine: m, desktops: [[placed]], loose: [loose] },
      { machine: mini, desktops: [[]], loose: [] },
    ])
  })

  test("only one's own sessions on the machines given", () => {
    const l = layOut([m], [at(1, 1, '', { mine: false }), at(2, 1, '', { machine: 'gone' }),
      at(2, 2, '', { machine: undefined }), session({ mine: false })])
    expect(l).toEqual({ columns: [], rows: [{ machine: m, desktops: [], loose: [] }] })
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
