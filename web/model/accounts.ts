// The Claude accounts that one's own sessions use, and how near each is to its limits. Nobody else is told
// any of it: it comes from the details, which only the person of a session has. What a limit means comes from
// its window, its model and its amounts alone: its name and its note are texts for a person, as is the plan.
import { level } from '../../contract/load.ts'
import type { Details } from '../../contract/report.ts'
import type { WallSession } from '../../server/wall.ts'
import { keyOf } from './place.ts'
import { again, byTime } from './time.ts'

// percent: undefined where it is not known, and 0 where the end has passed and nothing newer is known.
// said: what is said of it, the whole sentence first, and then shorter ones for where there is less room. at: when
// it was read last, where that says how old the number is.
export type Limit = { key: string; label: string; percent?: number; said: Sentence[]; at?: string }
// strong: how full it is. Each part can be empty.
export type Sentence = { lead: string; strong: string; tail: string }
// using: how many of the sessions run. nearest: of all accounts, to what stops all work on it. unnamed: its
// limits are known, and not whose they are. apart: what tells it from another that reads the same.
export type Account = {
  key: string; name: string; plan?: string; sessions: WallSession[]; using: number; working: number
  limits: Limit[]; level: 'good' | 'warn' | 'crit' | 'unknown'; verdict: string
  nearest?: true; unnamed?: true; apart?: string
}

const wordsOf = ({ lead, strong, tail }: Sentence): string => [lead, strong].filter(Boolean).join(' ') + tail
export const inWords = ({ said }: Limit): string => wordsOf(said[0]!)

type Given = NonNullable<Details['limits']>[number]
type Kind = Pick<Given, 'name' | 'window' | 'model'>
type Reading = Given & { at: string }

const MINUTE = 60_000
const [HOURS, DAYS, MONTH] = ['5h', '7d', 'month'] as const
const WINDOWS = { [HOURS]: '5 hours', [DAYS]: '7 days', [MONTH]: 'Budget' }
const names = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

// One session can say opus, and another Opus.
const modelOf = ({ model }: Kind): string | undefined => model && `${model[0]!.toUpperCase()}${model.slice(1)}`
// The name stands there only where nobody says what the limit is of.
const labelOf = (limit: Kind): string => [limit.window ? WINDOWS[limit.window] : limit.name, modelOf(limit)].filter(Boolean).join(', ')
// The same for all readings of one limit.
const limitKey = ({ name, window, model }: Kind): string =>
  JSON.stringify([window ?? null, window ? null : name, model?.toLowerCase() ?? null])

// As the browser writes this currency: whole where it is whole. What is spent is cut and not rounded, since a
// budget of which a cent is left is not used up.
const money = (amount: number, currency = 'USD'): string => new Intl.NumberFormat('en', {
  style: 'currency', currency, roundingMode: 'trunc', trailingZeroDisplay: 'stripIfInteger',
}).format(amount)

// The order of the bars: it is never that of the numbers.
const rank = ({ window, model }: Kind): number => !window ? 4 : model ? 3 : Object.keys(WINDOWS).indexOf(window)

// What stops all work on an account: its five hours and its seven days, and the month of an account that has
// neither. The week of one model, or money beside the plan, can be used up and the rest goes on.
const isMain = ({ window, model }: Kind): boolean => !model && (window === HOURS || window === DAYS)
const decides = (limit: Kind, all: Kind[]): boolean =>
  isMain(limit) || (limit.window === MONTH && !limit.model && !all.some(isMain))

// When all of these have started again. Where one of them does not say when, nobody knows.
function lastEnd(limits: { resetsAt?: string }[]): string | undefined {
  const ends = limits.flatMap(l => l.resetsAt ?? [])
  return ends.length === limits.length ? ends.sort(byTime).at(-1) : undefined
}

// When the work of a session goes on that a limit stopped, by what it tells of its limits: when all that stop
// it have started again, and only where there is none of these, those of one model. An end before it stopped
// is that of an earlier limit.
export function goesOnAt(limits: Given[], since: string): string | undefined {
  const full = limits.filter(l => l.percent >= 100 && (l.resetsAt === undefined || byTime(since, l.resetsAt) < 0))
  const stops = full.filter(l => decides(l, limits))
  return lastEnd(stops.length ? stops : full.filter(l => l.window && l.model))
}

// What one reading says now. Where its end has passed, nothing is used any more.
export function readingOf(limit: Given, now: string) {
  const { percent, resetsAt, spent, budget, currency } = limit
  const free = resetsAt !== undefined && byTime(resetsAt, now) <= 0
  return {
    label: labelOf(limit), free, percent: free ? 0 : percent,
    when: resetsAt && again(resetsAt, now),
    amount: !free && spent !== undefined && budget !== undefined
      ? `${money(spent, currency)} of ${money(budget, currency)}` : undefined,
    period: limit.window === MONTH ? ' monthly' : '',
  }
}

const readAt = (s: WallSession): string => s.details!.limitsAt ?? s.lastSeen

// Two sessions can tell of one end with a few seconds between, and that is one end.
const sameEnd = (a: string, b: string): boolean => Math.abs(byTime(a, b)) < MINUTE

// The end of its five hours or its seven days that a session tells, while it lies ahead.
function endAhead(s: WallSession, window: string, now: string): string | undefined {
  const end = s.details!.limits?.find(l => l.window === window && !l.model)?.resetsAt
  return end !== undefined && byTime(end, now) > 0 ? end : undefined
}

// Of several readings of one limit, those that hold, the one that counts first. Sessions tell of it at
// different times, and what is used only grows until the limit starts again: so of those with the same end
// the highest counts, and of different ends the latest. Where no end is told, the newest counts.
function holding(readings: Reading[], now: string): Reading[] {
  const newest = readings.reduce((a, b) => (byTime(a.at, b.at) || a.percent - b.percent) < 0 ? b : a)
  const ends = readings.filter(r => r.resetsAt !== undefined)
  const last = ends.length > 0 && ends.reduce((a, b) => byTime(a.resetsAt!, b.resetsAt!) < 0 ? b : a)
  if (!last || (newest.resetsAt === undefined && byTime(last.resetsAt!, now) <= 0)) return [newest]
  return ends.filter(r => sameEnd(r.resetsAt!, last.resetsAt!)).sort((a, b) => b.percent - a.percent || byTime(b.at, a.at))
}

type Known = Limit & Pick<Kind, 'window' | 'model'> & { decides: boolean; resetsAt?: string }

function limitsOf(sessions: WallSession[], now: string): Known[] {
  const all = sessions.flatMap(s => (s.details!.limits ?? []).map((limit): Reading => ({ ...limit, at: readAt(s) })))
  const readings = Map.groupBy(all, limitKey)
  const kinds: Kind[] = [...readings.values()].map(([one]) => one!)
  // These two keep their places while one is not known. A seat that has a budget alone has neither.
  if (kinds.some(isMain)) for (const window of [HOURS, DAYS])
    if (!kinds.some(k => isMain(k) && k.window === window)) kinds.push({ name: window, window })
  return kinds.sort((a, b) => rank(a) - rank(b) || names.compare(labelOf(a), labelOf(b)))
    .map(kind => limitOf(kind, readings.get(limitKey(kind)) ?? [], decides(kind, kinds), now))
}

function limitOf(kind: Kind, readings: Reading[], decides: boolean, now: string): Known {
  const { window, model } = kind
  const label = labelOf(kind)
  const known = { key: limitKey(kind), label, window, model, decides }
  if (!readings.length) return { ...known, said: sentences(kind, '', [', not known']) }
  const held = holding(readings, now)
  const { resetsAt } = held[0]!
  const { percent, free, when, amount, period } = readingOf(held[0]!, now)
  if (free) return { ...known, resetsAt, percent, said: freeSince(kind, when!) }
  return {
    ...known, resetsAt, percent, at: held.map(r => r.at).sort(byTime).at(-1)!,
    said: sentences(kind, amount ?? `${Math.floor(percent)}%`, when
      ? [`${amount ? period : ''}, starts again ${when}`, `, starts again ${when}`, `, again ${when}`, ...timesOf(when).map(t => `, ${t}`)]
      : [amount ? period : '', '']),
  }
}

// Before a date the day of the week can go, and then the comma: "Sat 9 Jan, 02:13", "9 Jan, 02:13", "9 Jan 02:13".
function timesOf(when: string): string[] {
  const date = when.replace(/^\w{3} (?=\d+ )/, '')
  return [when, date, date.replace(',', '')]
}
// Where the model's name says which limit it is, the window can go: "7 days, Opus", "Opus".
const leadsOf = (kind: Kind): string[] => [labelOf(kind), modelOf(kind) ?? labelOf(kind)]

// The same with one tail after the other, and then with the shorter name. The amount of a month says by itself
// what it is.
function sentences(kind: Kind, strong: string, tails: string[]): Sentence[] {
  const bare = strong.includes(' of ') && kind.window === MONTH && !kind.model
  const [long, short] = bare ? ['', ''] : leadsOf(kind)
  return different([
    ...tails.map(tail => ({ lead: long!, strong, tail })),
    ...tails.slice(-3).map(tail => ({ lead: short!, strong, tail })),
  ])
}
// The window goes before "since", or "7 days, free Wed 14:25" would sound like a time to come.
function freeSince(kind: Kind, when: string): Sentence[] {
  const [long, short] = leadsOf(kind)
  return different([
    { lead: long!, strong: '', tail: `, free again since ${when}` },
    ...[long!, short!].map(lead => ({ lead, strong: '', tail: `, free since ${when}` })),
    ...timesOf(when).map(time => ({ lead: short!, strong: '', tail: `, free ${time}` })),
  ])
}
const different = (all: Sentence[]): Sentence[] => all.filter((one, i) => i === all.findIndex(other => wordsOf(other) === wordsOf(one)))

// Whether a session has an account of which no limit is known. Another way of paying has none.
export const lacksLimits = ({ accountId, plan, limits }: Details): boolean => !limits?.length && !!(accountId || plan)

// Which sessions stand on one card, by the key of the card. The reporter says whose a session is only where
// it is certain. But the end of its seven days is an account's own, so a session without an account belongs
// to the one with the same end. What is left stands by its end, or, where it has a budget and nothing else,
// by the size of that. An end that has passed puts nothing together. Without a key a session has no card.
function keysOf(own: WallSession[], now: string): Map<WallSession, string | undefined> {
  const named = own.filter(s => s.details!.accountId)
  const told = (window: string) => own.flatMap(s => endAhead(s, window, now) ?? []).sort(byTime)
  const ends = { [HOURS]: told(HOURS), [DAYS]: told(DAYS) }
  // Of ends that are one, the earliest stands for all.
  const keyOfEnd = (window: '5h' | '7d', end: string) => `end ${window} ${ends[window].find(e => sameEnd(e, end))}`

  return new Map(own.map((s) => {
    const { accountId, account, plan, limits = [] } = s.details!
    if (accountId) return [s, `id ${accountId}`]
    const [hours, days] = [endAhead(s, HOURS, now), endAhead(s, DAYS, now)]
    if (days !== undefined) {
      const owners = new Set(named.filter((n) => {
        const end = endAhead(n, DAYS, now)
        return end !== undefined && sameEnd(end, days)
      }).map(n => n.details!.accountId))
      return [s, owners.size === 1 ? `id ${[...owners][0]}` : keyOfEnd(DAYS, days)]
    }
    if (hours !== undefined) return [s, keyOfEnd(HOURS, hours)]
    const only = limits.every(l => l.window === MONTH && !l.model && !readingOf(l, now).free)
    if (only && limits[0]?.budget !== undefined) return [s, `budget ${money(limits[0].budget, limits[0].currency)}`]
    // What is paid another way, such as with an API key, has the name of that way and no plan.
    return [s, account && !plan && !limits.length ? `way ${account}` : undefined]
  }))
}

// One card for each account of which a session is on the wall, by name, and those last that have none.
// unknown: the sessions of which neither account nor limits are known, which have no card.
export function accountsOf(sessions: WallSession[], now: string): { accounts: Account[]; unknown: WallSession[] } {
  const own = sessions.filter(s => s.mine && s.details)
  const keys = keysOf(own, now)
  const made = [...Map.groupBy(own, s => keys.get(s))]
    .flatMap(([key, here]) => key === undefined ? [] : accountOf(key, here, now))
  // Those of which another has the same name and plan.
  const alike = (all: typeof made) => [...Map.groupBy(all, ({ account: a }) => `${a.name} ${a.plan}`).values()]
    .filter(same => same.length > 1).flat()

  const withId = made.filter(({ account }) => account.key.startsWith('id '))
  for (const { account: a } of new Set([...alike(withId), ...withId.filter(({ account }) => !account.name)]))
    a.name = `${a.name || 'Account'} ${a.key.slice(3, 7)}`
  for (const { account, limits } of alike(made)) {
    const apart = apartOf(account.key, limits, now)
    if (apart) account.apart = apart
  }
  const accounts = made.map(({ account }) => account).sort((a, b) => Number(!!a.unnamed) - Number(!!b.unnamed)
    || names.compare(a.name, b.name) || names.compare(a.plan ?? '', b.plan ?? '') || byKey(a.key, b.key))

  const known = made.filter(({ account }) => account.level !== 'unknown')
  if (known.length > 1) known.reduce((a, b) => {
    const more = fullest(b.limits) - fullest(a.limits) || accounts.indexOf(a.account) - accounts.indexOf(b.account)
    return more > 0 ? b : a
  }).account.nearest = true
  return { accounts, unknown: own.filter(s => !keys.get(s)) }
}

// By the budgets, and then by the time of their ends.
const byKey = (a: string, b: string): number => {
  const end = (key: string) => key.startsWith('end ') ? key.slice(key.lastIndexOf(' ') + 1) : ''
  return end(a).localeCompare(end(b)) || a.localeCompare(b)
}

function apartOf(key: string, limits: Known[], now: string): string | undefined {
  if (key.startsWith('budget ')) return `${key.slice('budget '.length)} monthly`
  for (const [window, words] of [[DAYS, 'seven days end'], [HOURS, 'five hours end']]) {
    const end = limits.find(l => l.window === window && !l.model)?.resetsAt
    if (end !== undefined && byTime(end, now) > 0) return `${words} ${again(end, now)}`
  }
}

const fullest = (limits: Known[]): number => Math.max(...limits.filter(l => l.decides).map(l => l.percent ?? 0))

// A person's own organization is called after them.
const isOwn = (organization: string): boolean => /['’]s organi[sz]ation$/i.test(organization)

function accountOf(key: string, sessions: WallSession[], now: string): { account: Account; limits: Known[] } {
  // What is said of an account, by the session that read it last.
  const told = sessions.toSorted((a, b) => byTime(readAt(b), readAt(a))).map(s => s.details!)
  const say = (field: 'account' | 'organization' | 'plan') => told.find(d => d[field])?.[field]
  const [organization, plan] = [say('organization'), say('plan')]
  const name = organization && !isOwn(organization) ? organization : say('account')
  const unnamed = !name && !key.startsWith('id ')
  const limits = limitsOf(sessions, now)
  return {
    limits,
    account: {
      key, name: unnamed ? 'Another account' : name ?? '', ...(plan && { plan }), ...(unnamed && { unnamed }),
      sessions, limits,
      using: sessions.filter(s => !s.canDismiss).length, working: sessions.filter(s => s.state === 'working').length,
      ...verdictOf(limits.filter(l => l.decides && l.percent !== undefined), now),
    },
  }
}

// deciding: what stops all work on the account, as far as it is known.
function verdictOf(deciding: Known[], now: string): Pick<Account, 'level' | 'verdict'> {
  if (!deciding.length) return { level: 'unknown', verdict: 'Limits not known' }
  const most = Math.max(...deciding.map(l => l.percent!))
  const of = level('memory', most) // red and yellow begin where they do for a machine's memory
  if (most < 100) return { level: of, verdict: { good: 'Room left', warn: 'Filling up', crit: 'Almost used up' }[of] }
  const last = lastEnd(deciding.filter(l => l.percent! >= 100))
  return { level: of, verdict: `Used up${last ? ` until ${again(last, now)}` : ''}` }
}

// The account that these sessions were on, by their keys: it can have got a name since, or another end. Where
// they have parted, it is the one with most of them.
export function found(accounts: Account[], held: ReadonlySet<string>): Account | undefined {
  const count = (a: Account) => a.sessions.filter(s => held.has(keyOf(s))).length
  const all = accounts.filter(a => count(a) > 0)
  return all.length ? all.reduce((a, b) => count(b) > count(a) ? b : a) : undefined
}
