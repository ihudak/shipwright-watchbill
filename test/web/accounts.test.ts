import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Details } from '../../contract/report.ts'
import type { WallSession } from '../../server/wall.ts'
import { type Account, accountsOf } from '../../web/model/accounts.ts'
import { byContext, contextStep, usedOf } from '../../web/model/context.ts'

const NOW = Date.parse('2027-01-02T12:00:00.000Z') // a Saturday
const iso = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString() // from now
const now = iso(0)
beforeEach(() => vi.stubEnv('TZ', 'UTC'))
afterEach(() => vi.unstubAllEnvs())

let count = 0
const session = (details: Details | undefined, over: Partial<WallSession> = {}): WallSession => ({
  id: `s${String(++count).padStart(3, '0')}`, person: { id: 'me', name: 'Ana' }, mine: true, state: 'working',
  since: iso(-1), startedAt: iso(-600), lastSeen: now, summary: '', canDismiss: false, ...(details && { details }), ...over,
})
const MAX = '5c1e9a0b7d42f386'
const TEAM = '00ff9a0b7d42f386'
const limit = (name: string, percent: number, ends?: number, note?: string) =>
  ({ name, percent, ...(ends !== undefined && { resetsAt: iso(ends) }), ...(note && { note }) })
const max = (limits?: ReturnType<typeof limit>[], at = -1, more: Details = {}): Details =>
  ({ accountId: MAX, account: 'Ana', plan: 'Max', ...(limits && { limits, limitsAt: iso(at) }), ...more })
const of = (...sessions: WallSession[]) => accountsOf(sessions, now)
const names = (all: Account[]) => all.map(a => [a.name, a.plan, a.sessions.length])
// What the bars of one account say.
const bars = (account: Account | undefined) => account!.limits.map(l => [l.label, l.percent, l.words])

describe('the accounts', () => {
  test('one for each id, by name, whatever the order and the numbers', () => {
    const team = { accountId: TEAM, account: 'Ana', organization: 'Orchard Ltd', plan: 'Team' }
    const all = of(session({ ...team, limits: [limit('5h', 99, 60)] }), session(max()), session(team), session(max()))
    expect(names(all)).toEqual([['Ana', 'Max', 2], ['Orchard Ltd', 'Team', 2]])
    expect(new Set(all.map(a => a.key)).size).toBe(2)
  })

  test.each([
    ["Ana's Organization", 'Ana'], ["Ana’s organization", 'Ana'], ['Orchard Ltd', 'Orchard Ltd'], [undefined, 'Ana'],
  ])('a person\'s own organization, %s, goes by the name of the account: %s', (organization, name) => {
    expect(of(session(max(undefined, 0, { ...(organization && { organization }) })))[0]!.name).toBe(name)
  })

  test('two of the same name and plan are told apart by the start of their ids', () => {
    expect(names(of(session(max()), session({ ...max(), accountId: TEAM })))).toEqual([['Ana 00ff', 'Max', 1], ['Ana 5c1e', 'Max', 1]])
  })

  test('without any name there is still a word for it', () => {
    expect(names(of(session({ accountId: MAX })))).toEqual([['Account 5c1e', undefined, 1]])
  })

  test('how many use it now, and how many of these work: not those of which nothing is heard, or that crashed', () => {
    const [one] = of(session(max()), session(max(), { state: 'done' }),
      session(max(), { state: 'no-signal', canDismiss: true }), session(max(), { state: 'stopped', canDismiss: true }))
    expect([one!.sessions.length, one!.using, one!.working]).toEqual([4, 2, 1])
  })

  test('of others, and where the details are not told, there is none', () => {
    expect(of(session(undefined), session(max(), { mine: false }))).toEqual([])
  })

  // The reporter names an account only where it is certain. The end of its seven days is an account's own.
  const seven = (ends: number, more: Details = {}) => session({ limits: [limit('5h', 5, 60), limit('7d', 20, ends)], ...more })

  test('sessions whose seven days end at the same time stand on one card, which has the account of any of them', () => {
    const all = of(seven(4000), seven(4000.5, { accountId: MAX, account: 'Ana', plan: 'Max' }), session(max()), seven(5000))
    expect(names(all)).toEqual([['Ana', 'Max', 3], ['Another account', undefined, 1]])
    expect(all[0]!.key).toBe(`id ${MAX}`)
  })

  test('what is left is a card for each end, and last one for all that say neither limits nor account', () => {
    const month = (spent: string) => session({ limits: [limit('usage', 40, undefined, `$${spent} monthly`)] })
    const all = of(session({ folder: '/x' }), seven(5000), seven(4000), seven(5000.5), session({ account: 'Ana', plan: 'Max' }),
      month('400.00 / $1000.00'), month('410.00 / $1000.00'), month('4.00 / $50.00'), session({ limits: [limit('5h', 5, 60)] }))
    // By their ends: the five hours, the seven days, and the months by their budgets.
    expect(all.map(a => [a.name, a.sessions.length])).toEqual([
      ['Another account', 1], ['Another account', 1], ['Another account', 2], ['Another account', 2], ['Another account', 1],
      ['Account not known', 2],
    ])
    expect(new Set(all.map(a => a.key)).size).toBe(6)
  })

  test('an end that has passed puts nothing together', () => {
    const week = (more: Details = {}) => session({ limits: [limit('7d', 20, -5)], ...more })
    expect(names(of(week(), week({ accountId: MAX, account: 'Ana' }), week())))
      .toEqual([['Ana', undefined, 1], ['Account not known', undefined, 2]])
  })

  test('two accounts that are both certain stay two, also where their seven days end at the same time', () => {
    const all = of(seven(4000, { accountId: MAX, account: 'Ana' }), seven(4000, { accountId: TEAM, organization: 'Orchard Ltd' }), seven(4000))
    expect(names(all)).toEqual([['Ana', undefined, 1], ['Orchard Ltd', undefined, 1], ['Another account', undefined, 1]])
  })

  test('a session that is paid another way, such as with an API key, has the name of that way', () => {
    expect(names(of(session({ account: 'Bedrock' }), session({ account: 'Bedrock' }), session(max()))))
      .toEqual([['Ana', 'Max', 1], ['Bedrock', undefined, 2]])
  })
})

describe('the limits of an account', () => {
  test('in words, in an order that does not change with the numbers', () => {
    const [one] = of(session(max([
      limit('usage', 42.5, undefined, '$425.00 / $1000.00 monthly'), limit('7d-opus', 12, 2000), limit('7d', 81.9, 2700), limit('5h', 62, 140),
    ])))
    expect(bars(one)).toEqual([
      ['5 hours', 62, 'starts again 14:20'], ['7 days', 81.9, 'starts again Mon 09:00'],
      ['Month', 42.5, 'starts again 1 Feb'], ['7 days, Opus', 12, 'starts again Sun 21:20'],
    ])
    expect(one!.limits[2]!.amount).toBe('$425 of $1000')
  })

  test.each([
    ['$42.42 / $500.00 monthly', '$42 of $500'], ['$999.99 / $1000 monthly', '$999 of $1000'], ['EUR 5.00 / EUR 80.00 monthly', 'EUR 5 of EUR 80'],
    ['resets in 3 days', undefined],
  ])('the note %s is the amount %s: spent is cut, and not rounded', (note, amount) => {
    expect(of(session(max([limit('spend', 8, 60, note)])))[0]!.limits.find(l => l.name === 'spend')!.amount).toBe(amount)
  })

  test('of readings with the same end the highest counts, of different ends the latest', () => {
    const five = (percent: number, ends: number, at: number) => session(max([limit('5h', percent, ends)], at))
    expect(bars(of(five(60, 90, -1), five(62, 90.5, -30), five(99, -10, -60))[0])[0]).toEqual(['5 hours', 62, 'starts again 13:30'])
    expect(bars(of(five(99, 90, -1), five(3, 390, -1))[0])[0]).toEqual(['5 hours', 3, 'starts again 18:30'])
  })

  test('a monthly budget that was raised counts from the newest reading', () => {
    const month = (percent: number, note: string, at: number) => session(max([limit('usage', percent, undefined, note)], at))
    const [one] = of(month(100, '$500.00 / $500.00 monthly', -50), month(51, '$510.00 / $1000.00 monthly', -2), month(50, '$500.00 / $1000.00 monthly', -9))
    expect(one!.limits.find(l => l.label === 'Month')).toMatchObject({ percent: 51, amount: '$510 of $1000' })
  })

  test('where the end has passed it is empty and says since when, until a newer reading comes', () => {
    const [one] = of(session(max([limit('5h', 97, -40), limit('7d', 30, 3000)], -45)))
    expect(one!.limits[0]).toMatchObject({ percent: 0, free: true, words: 'free again since 11:20' })
    expect(one!.level).toBe('good')
    // And a month that is over: the reading is of December.
    const [other] = of(session(max([limit('usage', 97, undefined, '$970.00 / $1000.00 monthly')], -3 * 24 * 60)))
    expect(other!.limits.find(l => l.label === 'Month')).toMatchObject({ percent: 0, free: true, words: 'free again since 1 Jan' })
  })

  test('five hours and seven days have their place also while one of them is not known, but not on a plan without them', () => {
    expect(bars(of(session(max([limit('7d', 30, 3000)])))[0])).toEqual([['5 hours', undefined, 'not known'], ['7 days', 30, 'starts again Mon 14:00']])
    expect(bars(of(session({ accountId: TEAM, plan: 'Enterprise', limits: [limit('usage', 4, undefined, '$4.00 / $100.00 monthly')] }))[0]))
      .toEqual([['Month', 4, 'starts again 1 Feb']])
    expect(of(session(max()))[0]!.limits).toEqual([])
  })

  test('names with a space, and one that nobody knows here', () => {
    expect(bars(of(session(max([limit('5 h', 1, 60), limit('7 d', 2, 60), limit('tokens', 3)])))[0]).map(b => b[0]))
      .toEqual(['5 hours', '7 days', 'tokens'])
  })

  test('as of when they are: the newest reading, and the last word where no time is given', () => {
    expect(of(session(max([limit('5h', 1, 60)], -25)), session(max([limit('5h', 1, 60)], -40)))[0]!.at).toBe(iso(-25))
    expect(of(session({ ...max([limit('5h', 1, 60)]), limitsAt: undefined }, { lastSeen: iso(-7) }))[0]!.at).toBe(iso(-7))
    expect(of(session(max()))[0]!.at).toBeUndefined()
  })

  test.each<[number, string, string]>([
    [0, 'good', 'Room left'], [74.9, 'good', 'Room left'], [75, 'warn', 'Filling up'], [89.9, 'warn', 'Filling up'],
    [90, 'crit', 'Almost used up'], [99.9, 'crit', 'Almost used up'], [100, 'crit', 'Used up until 13:00'],
  ])('the fullest at %d %% is %s: %s', (percent, level, verdict) => {
    expect(of(session(max([limit('5h', percent, 60), limit('7d', 0, 3000)])))[0]).toMatchObject({ level, verdict })
  })

  test('without any limit it is not known how full it is', () => {
    expect(of(session(max()))[0]).toMatchObject({ level: 'unknown', verdict: 'Limits not known' })
  })

  test('the nearest to a limit is marked, where there are two to compare', () => {
    const team = (percent: number) => session({ accountId: TEAM, organization: 'Orchard Ltd', limits: [limit('5h', percent, 60)] })
    const nearest = (...sessions: WallSession[]) => of(...sessions).filter(a => a.nearest).map(a => a.name)
    expect(nearest(session(max([limit('5h', 10, 60), limit('7d', 50, 3000)])), team(40))).toEqual(['Ana'])
    expect(nearest(session(max([limit('5h', 99, -1), limit('7d', 30, 3000)])), team(40))).toEqual(['Orchard Ltd'])
    expect(nearest(session(max([limit('5h', 40, 60)])), team(40))).toEqual(['Ana'])
    expect(nearest(team(99), session(max()))).toEqual([])
  })
})

describe('the context', () => {
  const full = (contextPercent: number | undefined, over: Partial<WallSession> = {}) =>
    session(contextPercent === undefined ? {} : { contextPercent }, over)

  test('the fullest first, the older of two that are alike, and a count of those that tell none', () => {
    const [b, a, c] = [full(40, { startedAt: iso(-5) }), full(40, { startedAt: iso(-9) }), full(97)]
    const { ranked, silent } = byContext([b, full(undefined), a, c, full(99, { mine: false }), full(undefined)])
    expect([ranked, silent]).toEqual([[c, a, b], 2])
  })

  test('one that crashed has none any more', () => {
    expect(byContext([full(90, { state: 'stopped', canDismiss: true })])).toEqual({ ranked: [], silent: 0 })
    expect(byContext([full(90, { state: 'no-signal', canDismiss: true })]).ranked).toHaveLength(1)
  })

  test("the steps are the status line's, by the number that is shown", () => {
    expect([0, 19.9, 20, 69.9, 70, 89.9, 90, 100].map(contextStep))
      .toEqual(['low', 'low', 'some', 'some', 'much', 'much', 'full', 'full'])
  })

  test('how much that is', () => {
    expect(usedOf({ contextPercent: 96, contextWindow: 200_000 })).toBe('192k of 200k')
    expect(usedOf({ contextPercent: 9.55, contextWindow: 1_000_000 })).toBe('95.5k of 1M')
    expect(usedOf({ contextPercent: 9 })).toBeUndefined()
  })
})
