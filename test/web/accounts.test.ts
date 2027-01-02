import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Details } from '../../contract/report.ts'
import type { WallSession } from '../../server/wall.ts'
import { type Account, accountsOf, found, goesOnAt, inWords } from '../../web/model/accounts.ts'
import { byContext, compacting, contextStep, earlyOf, inWordsOf, nearlyFull, rests, sizeFrom, sizesOf, sizeText, usedOf } from '../../web/model/context.ts'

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
// What a limit is of. Its name is a text for a person, and must lead nobody to anything.
const WHAT = { '5h': { window: '5h' }, '7d': { window: '7d' }, '7d-opus': { window: '7d', model: 'Opus' }, month: { window: 'month' } } as const
type Given = NonNullable<Details['limits']>[number]
const limit = (what: keyof typeof WHAT, percent: number, ends?: number, money?: [spent: number, budget: number, currency?: string]): Given => ({
  name: '7d usage', ...WHAT[what], percent, ...(ends !== undefined && { resetsAt: iso(ends) }),
  ...(money && { spent: money[0], budget: money[1], ...(money[2] && { currency: money[2] }) }), note: '$1.00 / $2.00 monthly',
})
const max = (limits?: Given[], at = -1, more: Details = {}): Details =>
  ({ accountId: MAX, account: 'Ana', plan: 'Max', ...(limits && { limits, limitsAt: iso(at) }), ...more })
const of = (...sessions: WallSession[]) => accountsOf(sessions, now).accounts
const unknown = (...sessions: WallSession[]) => accountsOf(sessions, now).unknown
const names = (all: Account[]) => all.map(a => [a.name, a.plan, a.sessions.length])
// What the bars of one account say.
const bars = (account: Account | undefined) => account!.limits.map(inWords)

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
    expect(names(of(session({ accountId: MAX }), session({ accountId: TEAM }))).map(([name]) => name)).toEqual(['Account 00ff', 'Account 5c1e'])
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

  const budget = (spent: number, all: number, more: Details = {}) => session({ limits: [limit('month', 40, undefined, [spent, all])], ...more })

  test('what is left is a card for each end, and for each size of a budget where there is nothing else', () => {
    const rest = [session({ folder: '/x' }), session({ account: 'Ana', plan: 'Max' })]
    const all = [
      ...rest, seven(5000), seven(4000), seven(5000.5), budget(400, 1000), budget(410, 1000, { limitsAt: iso(1) }),
      budget(4, 50), session({ limits: [limit('5h', 5, 60)] }), session({ limits: [limit('5h', 6, 60.2)] }),
    ]
    expect(of(...all).map(a => [a.name, a.sessions.length, bars(a).at(-1)])).toEqual([
      ['Another account', 2, '$410 of $1,000 monthly'], ['Another account', 1, '$4 of $50 monthly'],
      ['Another account', 2, '7 days, not known'],
      ['Another account', 1, '7 days 20%, starts again Tue 06:40'], ['Another account', 2, '7 days 20%, starts again Tue 23:20'],
    ])
    expect(new Set(of(...all).map(a => a.key)).size).toBe(5)
    expect(of(budget(4, 50), budget(4, 50, { limits: [limit('month', 8, undefined, [4, 50, 'EUR'])] })).map(a => a.apart))
      .toEqual(['$50 monthly', '€50 monthly'])
    // What says neither limits nor account has no card.
    expect(unknown(...all)).toEqual(rest)
  })

  test('an end that has passed puts nothing together, and of itself makes no card', () => {
    const week = (more: Details = {}) => session({ limits: [limit('7d', 20, -5), limit('month', 3, undefined, [3, 10])], ...more })
    const all = [week(), week({ accountId: MAX, account: 'Ana' }), week()]
    expect(names(of(...all))).toEqual([['Ana', undefined, 1]])
    expect(unknown(...all)).toEqual([all[0], all[2]])
    const month = session({ limits: [limit('month', 3, -5, [3, 10])] })
    expect(unknown(month)).toEqual([month])
  })

  test('ends a few seconds apart are one end, in whatever order they come, and a minute apart are two', () => {
    for (const ends of [[4000, 4000.3, 4000.6], [4000.6, 4000, 4000.3]]) expect(of(...ends.map(end => seven(end)))).toHaveLength(1)
    expect(of(seven(4000), seven(4001.1))).toHaveLength(2)
    expect(of(...[60, 60.4].map(end => session({ limits: [limit('5h', 5, end)] })))).toHaveLength(1)
  })

  test('two that read the same say what tells them apart', () => {
    const ana = (ends: number) => seven(ends, { account: 'Ana', plan: 'Max' })
    expect(of(ana(4000), ana(2640), session(max())).map(a => [a.name, a.apart])).toEqual([
      ['Ana', undefined], ['Ana', 'seven days end Mon 08:00'], ['Ana', 'seven days end Tue 06:40'],
    ])
    expect(of(seven(4000), budget(4, 50), session({ limits: [limit('5h', 5, 60)] })).map(a => a.apart))
      .toEqual(['$50 monthly', 'five hours end 13:00', 'seven days end Tue 06:40'])
    expect(of(seven(4000))[0]!.apart).toBeUndefined()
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
  const OPUS = limit('7d-opus', 100, 2000) // Sunday 21:20
  const EXTRA = limit('month', 100, undefined, [50, 50])

  test('in words, in an order that does not change with the numbers', () => {
    const [one] = of(session(max([
      limit('month', 42.5, undefined, [425, 1000]), limit('7d-opus', 12, 2000), limit('7d', 81.9, 2700), limit('5h', 62, 140),
    ])))
    expect(bars(one)).toEqual([
      '5 hours 62%, starts again 14:20', '7 days 81%, starts again Mon 09:00', '$425 of $1,000 monthly',
      '7 days, Opus 12%, starts again Sun 21:20',
    ])
  })

  test.each<[[number, number, string?] | undefined, string]>([
    [[42.42, 500], '$42.42 of $500 monthly'], [[999.999, 1000], '$999.99 of $1,000 monthly'], [undefined, 'Budget 8%'],
    [[425, 1000, 'EUR'], '€425 of €1,000 monthly'], [[42.5, 1000, 'EUR'], '€42.50 of €1,000 monthly'],
    [[4200.9, 10_000, 'JPY'], '¥4,200 of ¥10,000 monthly'], [[1, 2, 'QXZ'], 'QXZ\u00a01 of QXZ\u00a02 monthly'],
  ])('a budget of %j is %s: what is spent is cut, and not rounded, and no end is made up', (money, said) => {
    expect(bars(of(session(max([limit('month', 8, undefined, money)])))[0])).toEqual([said])
    expect(bars(of(session(max([limit('month', 8, 60, money)])))[0])).toEqual([`${said}, starts again 13:00`])
  })

  test('an amount needs both values', () => {
    for (const one of [{ spent: 5 }, { budget: 50 }])
      expect(bars(of(session(max([{ name: 'x', window: 'month', percent: 8, ...one }])))[0])).toEqual(['Budget 8%'])
  })

  test('of readings with the same end the highest counts, of different ends the latest', () => {
    const five = (percent: number, ends: number, at: number) => session(max([limit('5h', percent, ends)], at))
    expect(bars(of(five(60, 90, -1), five(62, 90.5, -30), five(99, -10, -60))[0])[0]).toBe('5 hours 62%, starts again 13:30')
    expect(bars(of(five(99, 90, -1), five(3, 390, -1))[0])[0]).toBe('5 hours 3%, starts again 18:30')
  })

  test('of readings without an end the newest counts: last month does not beat this one', () => {
    const month = (percent: number, money: [number, number], at: number) => session(max([limit('month', percent, undefined, money)], at))
    const of1 = (...sessions: WallSession[]) => of(...sessions)[0]!
    expect(bars(of1(month(97, [970, 1000], -3 * 24 * 60), month(0.4, [4, 1000], -2)))).toEqual(['$4 of $1,000 monthly'])
    expect(bars(of1(month(100, [500, 500], -50), month(51, [510, 1000], -2)))).toEqual(['$510 of $1,000 monthly'])
    expect(bars(of1(month(40, [400, 1000], -2), month(41, [410, 1000], -2)))).toEqual(['$410 of $1,000 monthly'])
    // One whose end has passed gives way to a newer one that tells none, and one that still holds does not.
    const ends = (minutes: number) => session(max([limit('month', 97, minutes, [97, 100])], -60))
    expect(bars(of1(ends(-10), month(4, [4, 100], -2)))).toEqual(['$4 of $100 monthly'])
    expect(bars(of1(ends(60), month(4, [4, 100], -2)))).toEqual(['$97 of $100 monthly, starts again 13:00'])
  })

  test('where the end has passed it is empty and says since when, until a newer reading comes', () => {
    const [one] = of(session(max([limit('5h', 97, -40), limit('7d', 30, 3000)], -45)))
    expect(bars(one)[0]).toBe('5 hours, free again since 11:20')
    expect(one).toMatchObject({ level: 'good', limits: [{ percent: 0 }, { percent: 30 }] })
  })

  test('five hours and seven days have their place also while one of them is not known, but not on a seat without them', () => {
    expect(bars(of(session(max([limit('7d', 30, 3000)])))[0])).toEqual(['5 hours, not known', '7 days 30%, starts again Mon 14:00'])
    expect(bars(of(session({ accountId: TEAM, plan: 'Enterprise', limits: [limit('month', 4, undefined, [4, 100])] }))[0]))
      .toEqual(['$4 of $100 monthly'])
    expect(of(session(max()))[0]!.limits).toEqual([])
  })

  test('without a window the name and the percentage stand there, and nothing is concluded', () => {
    const named = (name: string, more: object = {}): Given => ({ name, percent: 100, ...more })
    const all = [named('5 hours'), named('7d'), named('usage', { note: '$5.00 / $5.00 monthly' }), named('extra money', { spent: 50.5, budget: 50 })]
    const [one] = of(session(max([...all, limit('5h', 1, 60)])))
    expect(bars(one)).toEqual([
      '5 hours 1%, starts again 13:00', '7 days, not known', '5 hours 100%', '7d 100%', 'extra money $50.50 of $50', 'usage 100%',
    ])
    expect(one!.verdict).toBe('Room left')
    expect(new Set(one!.limits.map(l => l.key)).size).toBe(6)
    // Nor is a session put on a card by them.
    expect(of(session({ limits: all.map(l => ({ ...l, resetsAt: iso(4000) })) }))).toEqual([])
    expect(of(session(max(all)))[0]!.verdict).toBe('Limits not known')
  })

  test('what there is less room for it says in shorter sentences, and the time is in each of them', () => {
    const week = 7 * 24 * 60
    const said = (...limits: Given[]) => of(session(max(limits)))[0]!.limits.at(-1)!.said.map(({ lead, strong, tail }) => `${lead}|${strong}|${tail}`)
    expect(said(limit('7d-opus', 97, week - 60))).toEqual([
      '7 days, Opus|97%|, starts again Sat 9 Jan, 11:00', '7 days, Opus|97%|, again Sat 9 Jan, 11:00', '7 days, Opus|97%|, Sat 9 Jan, 11:00',
      '7 days, Opus|97%|, 9 Jan, 11:00', '7 days, Opus|97%|, 9 Jan 11:00',
      'Opus|97%|, Sat 9 Jan, 11:00', 'Opus|97%|, 9 Jan, 11:00', 'Opus|97%|, 9 Jan 11:00',
    ])
    expect(said(limit('7d', 100, 60))).toEqual(['7 days|100%|, starts again 13:00', '7 days|100%|, again 13:00', '7 days|100%|, 13:00'])
    expect(said(limit('7d-opus', 97, -1000))).toEqual([
      '7 days, Opus||, free again since Fri 19:20', '7 days, Opus||, free since Fri 19:20', 'Opus||, free since Fri 19:20', 'Opus||, free Fri 19:20',
    ])
    expect(said(limit('month', 42, 60, [425, 1000, 'EUR']))).toEqual([
      '|€425 of €1,000| monthly, starts again 13:00', '|€425 of €1,000|, starts again 13:00', '|€425 of €1,000|, again 13:00', '|€425 of €1,000|, 13:00',
    ])
    expect(said(limit('month', 42, undefined, [425, 1000, 'EUR']))).toEqual(['|€425 of €1,000| monthly', '|€425 of €1,000|'])
  })

  test('a model is the same with other capital letters, and is shown with a capital first one', () => {
    const week = (model: string, percent: number) => session(max([{ name: 'x', window: '7d', model, percent, resetsAt: iso(3000) }]))
    expect(bars(of(week('opus', 12), week('Opus', 14), week('OPUS', 13))[0])).toEqual(['7 days, Opus 14%, starts again Mon 14:00'])
    expect(bars(of(week('sonnet', 100))[0])).toEqual(['7 days, Sonnet 100%, starts again Mon 14:00'])
  })

  test('a limit of one model says which, whatever its window', () => {
    const of1 = (window: '5h' | 'month', percent: number) =>
      bars(of(session(max([{ name: 'x', window, model: 'Opus', percent, resetsAt: iso(60) }])))[0]!)
    expect([of1('5h', 9), of1('5h', 100), of1('month', 9)].flat())
      .toEqual(['5 hours, Opus 9%, starts again 13:00', '5 hours, Opus 100%, starts again 13:00', 'Budget, Opus 9%, starts again 13:00'])
  })

  test('each limit says when it was read last, and the last word where no time is given', () => {
    const at = (...sessions: WallSession[]) => of(...sessions)[0]!.limits.map(l => l.at)
    expect(at(session(max([limit('5h', 1, 60)], -25)), session(max([limit('5h', 1, 60), limit('7d', 1, 3000)], -40)))).toEqual([iso(-25), iso(-40)])
    expect(at(session({ ...max([limit('5h', 1, 60)]), limitsAt: undefined }, { lastSeen: iso(-7) }))).toEqual([iso(-7), undefined])
    expect(at(session(max([limit('5h', 1, -10)], -25)))).toEqual([undefined, undefined]) // it is free since then
  })

  test.each<[number, string, string]>([
    [0, 'good', 'Room left'], [74.9, 'good', 'Room left'], [75, 'warn', 'Filling up'], [89.9, 'warn', 'Filling up'],
    [90, 'crit', 'Almost used up'], [99.9, 'crit', 'Almost used up'], [100, 'crit', 'Used up until 13:00'],
  ])('the fullest at %d %% is %s: %s', (percent, level, verdict) => {
    expect(of(session(max([limit('5h', percent, 60), limit('7d', 0, 3000)])))[0]).toMatchObject({ level, verdict })
  })

  test('only what stops all work decides: a full week of one model, or extra money, does not', () => {
    const [one] = of(session(max([limit('5h', 10, 60), limit('7d', 20, 3000), OPUS, EXTRA])))
    expect(one).toMatchObject({ level: 'good', verdict: 'Room left' })
    expect(bars(one).slice(2)).toEqual(['$50 of $50 monthly', '7 days, Opus 100%, starts again Sun 21:20'])
    expect(one!.limits.slice(2).map(l => l.percent)).toEqual([100, 100]) // the bars stay red
    // A seat with neither of the two has its budget alone to go by.
    expect(of(session({ accountId: TEAM, plan: 'Enterprise', limits: [EXTRA] }))[0]).toMatchObject({ level: 'crit', verdict: 'Used up' })
    expect(of(session(max([OPUS])))[0]).toMatchObject({ level: 'unknown', verdict: 'Limits not known' })
  })

  test.each(['Enterprise', 'Max', undefined])('a full month decides where there is nothing else, also on the plan %s, which is a text for a person', (plan) => {
    const [one] = of(session({ accountId: TEAM, ...(plan && { plan }), limits: [EXTRA] }))
    expect([one!.verdict, bars(one)]).toEqual(['Used up', ['$50 of $50 monthly']])
  })

  test('where both that decide are full, the later end counts', () => {
    expect(of(session(max([limit('5h', 100, 60), limit('7d', 100, 3000)])))[0]!.verdict).toBe('Used up until Mon 14:00')
    expect(of(session(max([limit('5h', 100, 60), limit('7d', 100, 30)])))[0]!.verdict).toBe('Used up until 13:00')
  })

  test('without any limit it is not known how full it is', () => {
    expect(of(session(max()))[0]).toMatchObject({ level: 'unknown', verdict: 'Limits not known' })
  })

  test('the nearest to a limit is marked by what decides, where there are two to compare', () => {
    const team = (percent: number, ...more: Given[]) =>
      session({ accountId: TEAM, organization: 'Orchard Ltd', limits: [limit('5h', percent, 60), ...more] })
    const nearest = (...sessions: WallSession[]) => of(...sessions).filter(a => a.nearest).map(a => a.name)
    expect(nearest(session(max([limit('5h', 10, 60), limit('7d', 50, 3000)])), team(40))).toEqual(['Ana'])
    expect(nearest(session(max([limit('5h', 99, -1), limit('7d', 30, 3000)])), team(40))).toEqual(['Orchard Ltd'])
    expect(nearest(session(max([limit('5h', 96, 60)])), team(40, OPUS, EXTRA))).toEqual(['Ana'])
    expect(nearest(session(max([limit('5h', 40, 60)])), team(40))).toEqual(['Ana'])
    expect(nearest(team(99), session(max()))).toEqual([])
  })
})

describe('a session that a limit stopped goes on', () => {
  const since = iso(-30)
  test.each<[string, Given[], number | undefined]>([
    ['at the end of the five hours, and not of a full week of one model', [limit('5h', 100, 60), limit('7d', 50, 900), limit('7d-opus', 100, 3000)], 60],
    ['at the later end of two that stop all work', [limit('7d', 100, 900), limit('5h', 100, 60)], 900],
    ['at the end of the week of its model, where nothing else is full', [limit('5h', 99, 60), limit('7d-opus', 100, 3000)], 3000],
    ['at the end of its month, where it has neither of the two', [limit('month', 100, 5000)], 5000],
    ['nobody knows when, where one of those that stop it has no end', [limit('5h', 100), limit('7d', 100, 900)], undefined],
    ['nobody knows when, where only extra money is full', [limit('5h', 9, 60), limit('month', 100, 5000)], undefined],
    ['nobody knows when, where no window is told', [{ name: '5h', percent: 100, resetsAt: iso(60) }], undefined],
    ['not at an end from before it stopped', [limit('5h', 100, -40), limit('7d-opus', 100, 3000)], 3000],
  ])('%s', (_, limits, minutes) => {
    expect(goesOnAt(limits, since)).toBe(minutes === undefined ? undefined : iso(minutes))
  })
})

describe('an account that is pressed', () => {
  const limits = (ends: number) => ({ limits: [limit('7d', 20, ends)] })
  const keys = (a: Account | undefined) => a?.sessions.map(s => s.id)

  test('is found again by any session that was on it, when it gets a name, when its end shifts, and when sessions go', () => {
    const [one, two, other] = [session(limits(4000)), session(limits(4000)), session(limits(6000))]
    const before = of(one, two, other)
    const held = new Set(before.find(a => a.sessions.includes(one))!.sessions.map(s => `me ${s.id}`))
    expect(keys(found(before, held))).toEqual([one.id, two.id])
    const named = { ...one, details: { ...one.details, accountId: MAX, account: 'Ana' } }
    expect(found(of(named, two, other), held)).toMatchObject({ name: 'Ana', sessions: [named, two] })
    const shifted = [one, two].map(s => ({ ...s, details: limits(3999.9) }))
    expect(keys(found(of(...shifted, other), held))).toEqual([one.id, two.id])
    expect(keys(found(of(two, other), held))).toEqual([two.id])
    expect(found(of(other), held)).toBeUndefined()
  })

  test('where its sessions have parted it is the one with most of them', () => {
    const three = [session(limits(4000)), session(limits(4000)), session(limits(4000))]
    const held = new Set(three.map(s => `me ${s.id}`))
    const parted = three.map((s, i) => ({ ...s, details: limits(i ? 9000 : 4000) }))
    expect(keys(found(of(...parted), held))).toEqual(three.slice(1).map(s => s.id))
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
    expect(byContext([full(90, { state: 'stopped', canDismiss: true })])).toEqual({ ranked: [], silent: 0, later: 0 })
    expect(byContext([full(90, { state: 'no-signal', canDismiss: true })]).ranked).toHaveLength(1)
  })

  test('nearly full are those from 80 % on, whatever they do, but not what crashed', () => {
    expect(nearlyFull([full(79.9), full(80), full(97, { state: 'working' }), full(99, { state: 'stopped' }), full(undefined),
      full(99, { mine: false }), full(99, { state: 'stopped', canDismiss: true })])).toBe(3)
    expect(nearlyFull([full(12)])).toBe(0)
  })

  test('one without a signal stands at the end, and is not nearly full: what it says is old', () => {
    const [a, b, c, d] = [full(99, { state: 'no-signal' }), full(81), full(3), full(40, { state: 'no-signal' })]
    expect(byContext([a, b, c, d]).ranked).toEqual([b, c, a, d])
    expect(nearlyFull([a, b, c, d])).toBe(1)
  })

  test("the steps are the status line's, by the number that is shown", () => {
    expect([0, 19.9, 20, 69.9, 70, 89.9, 90, 100].map(contextStep))
      .toEqual(['low', 'low', 'some', 'some', 'much', 'much', 'full', 'full'])
  })

  // The percentage is one of either size, by the version of Claude Code, so nothing is worked out from it.
  const context = { contextPercent: 96, contextWindow: 1_000_000, tokensIn: 384_000 }
  test.each<[string, Details, string | undefined, string | undefined]>([
    ['of the size at which Claude compacts', { ...context, compactAt: 400_000, autoCompact: true }, '384k of 400k', 'Claude compacts near 400k'],
    ['the same where only that size is told', { ...context, compactAt: 400_000 }, '384k of 400k', 'Claude compacts near 400k'],
    ['of the whole window where it does not', { ...context, autoCompact: false }, '384k of 1M', 'Claude does not compact by itself here'],
    ['whatever size is told then', { ...context, compactAt: 400_000, autoCompact: false }, '384k of 1M', 'Claude does not compact by itself here'],
    ['alone where nobody says which', context, '384k', undefined],
    ['alone where the size is not known', { ...context, autoCompact: true }, '384k', undefined],
    ['alone where the window is not known', { tokensIn: 95_500, autoCompact: false }, '95.5k', 'Claude does not compact by itself here'],
    ['nothing where no tokens are told', { contextPercent: 96, contextWindow: 1_000_000, compactAt: 400_000 }, undefined, 'Claude compacts near 400k'],
  ])('how much that is: %s', (_, details, used, what) => {
    expect([usedOf(details), compacting(details)]).toEqual([used, what])
  })
})

describe('where Claude compacts too early', () => {
  const K = 1000
  const M = 1_000_000
  const at = (compactAt: number | undefined, more: Details = {}, over: Partial<WallSession> = {}) =>
    session({ contextPercent: 10, contextWindow: M, ...(compactAt !== undefined && { compactAt }), ...more }, over)
  // What is said of each of them, in their order.
  const said = (sessions: WallSession[], wish?: number) => {
    const early = earlyOf(sessions, wish)
    return sessions.map(s => early.has(s) ? inWordsOf(early.get(s)!) : undefined)
  }

  test('below the size that its person wants, whatever else is told', () => {
    expect(said([at(400 * K), at(M), at(400 * K, { compactSet: 300 * K })], M))
      .toEqual(['Claude compacts near 400k, and you want 1M', undefined, 'Claude compacts near 400k, and you want 1M'])
    // Who wants 400k is not warned of it, also where others have more, or more is set.
    expect(said([at(400 * K), at(M), at(400 * K, { compactSet: M })], 400 * K)).toEqual([undefined, undefined, undefined])
  })

  test('where the model has less than that, all that it has is enough', () => {
    const small = (compactAt: number) => at(compactAt, { contextWindow: 200 * K })
    expect(said([small(200 * K), small(150 * K)], M)).toEqual([undefined, 'Claude compacts near 150k, and you want 200k'])
    expect(said([at(400 * K, { contextWindow: undefined })], M)).toEqual(['Claude compacts near 400k, and you want 1M'])
  })

  test('without a wish, where another size is set than is in force', () => {
    expect(said([at(400 * K, { compactSet: M }), at(400 * K)])).toEqual(['Claude compacts near 400k, and 1M is set', undefined])
    expect(said([at(400 * K, { compactSet: 200 * K })])).toEqual([undefined]) // it comes later than is set
  })

  test('or where another of theirs with a window of the same size has more', () => {
    const words = 'Claude compacts near 400k, and others of yours near 1M'
    expect(said([at(400 * K), at(M), at(400 * K), at(200 * K, { contextWindow: 200 * K })])).toEqual([words, undefined, words, undefined])
    expect(said([at(400 * K), at(400 * K)])).toEqual([undefined, undefined]) // the same everywhere
    expect(said([at(400 * K), at(M, {}, { mine: false })])).toEqual([undefined, undefined])
    expect(said([at(400 * K), at(M, { autoCompact: false })])).toEqual([undefined, undefined])
    expect(said([at(400 * K), at(M, {}, { state: 'no-signal', canDismiss: true })])).toEqual([words, undefined])
    // An estimate gives a size that somebody could set.
    expect(said([at(400 * K), at(987_321)])[0]).toBe('Claude compacts near 400k, and others of yours near 990k')
  })

  test('a tenth less is as good as the same, since it is measured', () => {
    expect(said([at(900 * K), at(899 * K)], M)).toEqual([undefined, 'Claude compacts near 899k, and you want 1M'])
  })

  test('none of which it is not known, that does not compact, that crashed, or of which nothing is heard', () => {
    expect(said([at(undefined), at(undefined, { compactSet: M }), at(400 * K, { autoCompact: false }),
      at(400 * K, {}, { state: 'stopped', canDismiss: true }), at(400 * K, {}, { state: 'no-signal', canDismiss: true }),
      session(undefined)], M)).toEqual(Array(6).fill(undefined))
  })

  test('in the list by context these come first, the fullest of them on top', () => {
    const [a, b, c, d, e] = [at(M, { contextPercent: 97 }), at(400 * K, { contextPercent: 3 }), at(400 * K, { contextPercent: 50 }),
      at(M, { contextPercent: 1 }, { state: 'no-signal' }), at(400 * K, { contextPercent: undefined })]
    const all = [a, b, c, d, e]
    expect(byContext(all, earlyOf(all, M))).toEqual({ ranked: [c, b, e, a, d], silent: 0, later: 1 }) // e tells no context all the same
    expect(byContext(all)).toEqual({ ranked: [a, c, b, d], silent: 0, later: 1 })
  })

  test.each<[string, number | null | undefined]>([
    ['1M', M], ['1 m', M], ['1.5M', 1_500_000], ['400k', 400 * K], ['400K', 400 * K], ['1000000', M], [' 1,000,000 ', M], ['', null], ['  ', null],
    ['100k', 100 * K], ['99k', undefined], ['400', undefined], ['100M', 100 * M], ['101M', undefined], ['much', undefined], ['-1M', undefined],
    ['1M tokens', undefined], ['0.1234567M', undefined],
    // A comma is one between thousands, and nothing else.
    ['1,5M', undefined], ['1,500k', 1_500_000], ['10,00000', undefined], ['1,0000,000', undefined], [',400k', undefined], ['1,000.5k', 1_000_500],
  ])('"%s" is a size of %s', (text, size) => {
    expect(sizeFrom(text)).toBe(size)
  })

  test('a size is written so that it reads as the same', () => {
    for (const [size, text] of [[M, '1M'], [400 * K, '400k'], [1_500_000, '1.5M'], [1_234_567, '1234567']] as const)
      expect([sizeText(size), sizeFrom(text)]).toEqual([text, size])
    expect(sizeText(null)).toBe('')
  })
})

describe('where nobody says at which size Claude compacts', () => {
  const sized = (over: Partial<WallSession> = {}) => session({ compactAt: 1_000_000 }, over)
  const none = (over: Partial<WallSession> = {}, details: Details = { folder: '/x' }) => session(details, over)
  const said = (...sessions: WallSession[]) => sessions.map(s => sizesOf(sessions, now).unsized.has(s))

  test('it is said of a session where another of theirs says one', () => {
    expect(said(sized(), none(), none({}, { contextPercent: 9, autoCompact: true }))).toEqual([false, true, true])
    expect(said(session({ autoCompact: false }), none())).toEqual([false, true])
    expect(said(none(), none())).toEqual([false, false])
    expect(said(sized({ mine: false }), none())).toEqual([false, false])
  })

  test('but not before its first answer, and not where it crashed, or nothing is heard of it', () => {
    expect(said(sized(), none({ startedAt: iso(-1.9) }), none({ startedAt: iso(-2) }))).toEqual([false, false, true])
    expect(said(sized(), none({ state: 'stopped', canDismiss: true }), none({ state: 'no-signal' }), session(undefined))).toEqual([false, false, false, false])
  })

  test('nor of one whose status line is there and has no answer to say it by: a new one, or one that was just compacted', () => {
    const line = { model: 'Opus 5.6', contextWindow: 1_000_000 }
    const all = [sized(), none({}, { ...line, tokensIn: 0 }), none({}, { model: 'Opus 5.6' }), none({}, { contextWindow: 1_000_000 }),
      none({ startedAt: iso(-1) }, line), none({}, { ...line, tokensIn: 5 }), none({}, { tokensIn: 0 }), none({ kind: 'background' }, line)]
    const { unsized, later } = sizesOf(all, now)
    expect(all.map(s => [unsized.has(s), later.has(s)])).toEqual([
      [false, false], [false, true], [false, true], [false, true], [false, true], [true, false], [true, false], [false, false],
    ])
    // Also where none of them says one now: those that were just compacted will.
    const { unsized: others, later: next } = sizesOf(all.slice(1), now)
    expect([others.size, next.size]).toEqual([2, 4])
    expect(sizesOf([all[5]!, all[6]!, all[7]!], now)).toEqual({ unsized: new Set(), later: new Set() })
    // So the list by context asks nobody for a status line that is there.
    expect(byContext(all, new Map(), unsized)).toMatchObject({ silent: 3, later: 4 })
  })

  test('nor of one in the background, which has no status line to say it', () => {
    const all = [sized({}), none({ kind: 'background' }), none({ kind: 'interactive' })]
    expect(said(...all)).toEqual([false, false, true])
    expect(byContext(all, new Map(), sizesOf(all, now).unsized).silent).toBe(2) // it is not asked how full it is either
  })

  test('in the list by context it stands by its fullness, and behind those that tell one where it tells none', () => {
    const all = [sized({ state: 'no-signal' }), none(), none({}, { contextPercent: 40 }), session({ compactAt: 1_000_000, contextPercent: 3 })]
    all[0]!.details!.contextPercent = 90
    expect(byContext(all, new Map(), sizesOf(all, now).unsized)).toEqual({ ranked: [all[2], all[3], all[1], all[0]], silent: 1, later: 0 })
  })
})

test('a conversation that rests is compacted too, from 200,000 tokens on', () => {
  const at = (tokensIn: number | undefined, over: Partial<WallSession> = {}, more: Details = {}) =>
    rests(session({ ...(tokensIn !== undefined && { tokensIn }), ...more }, { state: 'done', ...over }))
  expect([at(200_000), at(900_000, { state: 'needs-you' }), at(199_999), at(undefined)]).toEqual([true, true, false, false])
  expect(at(300_000, { state: 'stopped', reason: 'Usage limit' })).toBe(true) // it waits for its limit to end
  expect(at(300_000, { state: 'stopped', reason: 'Usage limit', canDismiss: true })).toBe(false) // it crashed
  // Not while it works, and not where Claude does not compact by itself, or nobody sits before it.
  expect([at(300_000, { state: 'working' }), at(300_000, { state: 'stopped' }), at(300_000, { mine: false }),
    at(300_000, {}, { autoCompact: false }), at(300_000, { kind: 'background' })]).toEqual([false, false, false, false, false])
})
