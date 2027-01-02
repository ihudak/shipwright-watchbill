// The Claude accounts that one's own sessions use, and how near each is to its limits. Nobody else is told
// any of it: it comes from the details, which only the person of a session has.
import { level } from '../../contract/load.ts'
import type { Details } from '../../contract/report.ts'
import type { WallSession } from '../../server/wall.ts'
import { again, byTime, dayOf } from './time.ts'

// percent: undefined where it is not known. free: its end has passed, and nothing newer is known.
// words: when it starts again. amount: of a budget, "$425 of $1000". note: as it was reported.
export type Limit = {
  name: string; label: string; percent?: number; words: string; free?: true; amount?: string; note?: string
}
// using: how many of the sessions run. at: when the limits were read last. nearest: of all accounts, to one
// of its limits. unnamed: its limits are known, and not whose they are.
export type Account = {
  key: string; name: string; plan?: string; sessions: WallSession[]; using: number; working: number
  limits: Limit[]; at?: string; level: 'good' | 'warn' | 'crit' | 'unknown'; verdict: string
  nearest?: true; unnamed?: true
}

type Reading = { percent: number; note?: string; end?: string; at: string }
type Given = NonNullable<Details['limits']>[number]

const MINUTE = 60_000
const names = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

// As the status line calls them, "5 h" and "5h" being one. The budget of a month has two names there, and
// some models have seven days of their own.
export function labelOf(name: string): string {
  const key = name.replace(/\s+/g, '').toLowerCase()
  if (key === '5h') return '5 hours'
  if (key === '7d') return '7 days'
  if (key === 'usage' || key === 'spend') return 'Month'
  const model = /^7d-(.+)$/.exec(key)?.[1]
  return model ? `7 days, ${model[0]!.toUpperCase()}${model.slice(1)}` : name
}

// The order of the bars: it is never that of the numbers.
const RANK = ['5 hours', '7 days', 'Month']
const rank = (label: string) => RANK.includes(label) ? RANK.indexOf(label) : label.startsWith('7 days, ') ? 3 : 4

// A budget comes without the time at which it starts again. A monthly one does so with the next month.
function endOf({ resetsAt, note }: Given, at: string): string | undefined {
  if (resetsAt !== undefined || !note?.endsWith(' monthly')) return resetsAt
  const read = new Date(at)
  return new Date(read.getFullYear(), read.getMonth() + 1, 1).toISOString()
}

// "$42.42 / $500.00 monthly"
const MONEY = /^(.*?)([\d.]+) \/ (.*?)([\d.]+)( .*)?$/
const budgetOf = (note = ''): string | undefined => MONEY.exec(note)?.[4]
function amountOf(note = ''): string | undefined {
  const [, sign, spent, , all] = MONEY.exec(note) ?? []
  return spent && all && `${sign}${Math.floor(Number(spent))} of ${sign}${Math.floor(Number(all))}`
}

const readAt = (s: WallSession): string => s.details!.limitsAt ?? s.lastSeen

// A time that two sessions tell can differ by a second or two.
const same = (a: string | undefined, b: string | undefined): boolean =>
  a === undefined || b === undefined ? a === b : Math.abs(byTime(a, b)) < MINUTE

// Of several readings of one limit, the one that holds. Sessions tell of it at different times, and what is
// used only grows until the limit starts again: so of those with the same end the highest counts, and of
// different ends the latest. A budget that was raised counts from the newest reading.
function holding(readings: Reading[]): Reading {
  const last = readings.reduce((a, b) => byTime(a.end ?? a.at, b.end ?? b.at) < 0 ? b : a)
  const alike = readings.filter(r => same(r.end, last.end)).sort((a, b) => byTime(b.at, a.at))
  const budget = budgetOf(alike[0]!.note)
  return alike.filter(r => budgetOf(r.note) === budget).reduce((a, b) => b.percent > a.percent ? b : a)
}

function limitsOf(sessions: WallSession[], now: string): Limit[] {
  const readings = new Map<string, { name: string; all: Reading[] }>()
  for (const s of sessions) for (const limit of s.details!.limits ?? []) {
    const label = labelOf(limit.name)
    const known = readings.get(label) ?? { name: limit.name, all: [] }
    known.all.push({ percent: limit.percent, note: limit.note, end: endOf(limit, readAt(s)), at: readAt(s) })
    readings.set(label, known)
  }
  // These two keep their places while one is not known. A seat that has a budget alone has neither.
  const windows = ['5 hours', '7 days']
  if (windows.some(label => readings.has(label)))
    for (const label of windows) if (!readings.has(label)) readings.set(label, { name: label, all: [] })
  return [...readings].sort(([a], [b]) => rank(a) - rank(b) || names.compare(a, b)).map(([label, { name, all }]): Limit => {
    if (!all.length) return { name, label, words: 'not known' }
    const { percent, end, note } = holding(all)
    const when = end && (label === 'Month' ? dayOf(end) : again(end, now))
    if (end !== undefined && byTime(end, now) <= 0)
      return { name, label, percent: 0, free: true, words: `free again since ${when}` }
    const amount = amountOf(note)
    return {
      name, label, percent, words: when ? `starts again ${when}` : '',
      ...(amount && { amount }), ...(note && { note }),
    }
  })
}

// The end of this limit as a session tells it, while it lies ahead.
function endAhead(s: WallSession, label: string, now: string): string | undefined {
  const limit = s.details!.limits?.find(l => labelOf(l.name) === label)
  const end = limit && endOf(limit, readAt(s))
  return end !== undefined && byTime(end, now) > 0 ? end : undefined
}

const UNKNOWN = 'unknown'

// Which sessions stand on one card. The reporter says whose a session is only where it is certain. But the
// end of its seven days is an account's own, so a session without an account belongs to the one with the
// same end. What is left stands by its end, and that of a month, which all have in common, by the budget.
function cardsOf(own: WallSession[], now: string): Map<string, WallSession[]> {
  const week = new Map(own.map(s => [s, endAhead(s, '7 days', now)]))
  const named = own.filter(s => s.details!.accountId)
  const ends: string[] = []
  // One name for the ends that are the same: the first that was seen, and they are looked at in their order.
  const endOfAll = (end: string) => ends.find(e => same(e, end)) ?? ends[ends.push(end) - 1]!
  for (const end of [...week.values()].sort()) if (end !== undefined) endOfAll(end)

  return Map.groupBy(own, (s) => {
    const { accountId, account, plan, limits } = s.details!
    if (accountId) return `id ${accountId}`
    const end = week.get(s)
    if (end !== undefined) {
      const owners = new Set(named.filter(n => same(week.get(n), end)).map(n => n.details!.accountId))
      return owners.size === 1 ? `id ${[...owners][0]}` : `end ${endOfAll(end)}`
    }
    const month = endAhead(s, 'Month', now)
    if (month !== undefined) return `end ${month} ${budgetOf(limits!.find(l => labelOf(l.name) === 'Month')!.note)}`
    const hours = endAhead(s, '5 hours', now)
    if (hours !== undefined) return `end ${hours.slice(0, 16)}`
    // What is paid another way, such as with an API key, has the name of that way and no plan.
    return account && !plan && !limits ? `way ${account}` : UNKNOWN
  })
}

// One card for each account of which a session is on the wall, by name, and those last that have none.
export function accountsOf(sessions: WallSession[], now: string): Account[] {
  const own = sessions.filter(s => s.mine && s.details)
  const all = [...cardsOf(own, now)].map(([key, here]) => accountOf(key, here, now))

  for (const alike of Map.groupBy(all.filter(a => a.key.startsWith('id ')), a => `${a.name} ${a.plan}`).values())
    if (alike.length > 1 || !alike[0]!.name) for (const a of alike) a.name = `${a.name || 'Account'} ${a.key.slice(3, 7)}`

  const last = (a: Account) => a.key === UNKNOWN ? 2 : a.unnamed ? 1 : 0
  all.sort((a, b) => last(a) - last(b) || names.compare(a.name, b.name) || names.compare(a.plan ?? '', b.plan ?? '')
    || a.key.localeCompare(b.key))

  const known = all.filter(a => a.level !== 'unknown')
  if (known.length > 1) known.reduce((a, b) => fullest(b) > fullest(a) ? b : a).nearest = true
  return all
}

const fullest = (a: Account): number => Math.max(...a.limits.map(l => l.percent ?? 0))

// A person's own organization is called after them.
const isOwn = (organization: string): boolean => /['’]s organi[sz]ation$/i.test(organization)

function accountOf(key: string, sessions: WallSession[], now: string): Account {
  // What is said of an account, by the session that read it last.
  const told = sessions.toSorted((a, b) => byTime(readAt(b), readAt(a))).map(s => s.details!)
  const say = (field: 'account' | 'organization' | 'plan') =>
    key === UNKNOWN ? undefined : told.find(d => d[field])?.[field]
  const [organization, plan] = [say('organization'), say('plan')]
  const name = organization && !isOwn(organization) ? organization : say('account')
  const unnamed = key.startsWith('end ') && !name
  const limits = limitsOf(sessions, now)
  const read = sessions.filter(s => s.details!.limits?.length).map(readAt).sort(byTime).at(-1)
  return {
    key, name: key === UNKNOWN ? 'Account not known' : unnamed ? 'Another account' : name ?? '',
    ...(plan && { plan }), ...(unnamed && { unnamed }), sessions, limits, ...(read && { at: read }),
    using: sessions.filter(s => !s.canDismiss).length, working: sessions.filter(s => s.state === 'working').length,
    ...verdictOf(limits),
  }
}

function verdictOf(limits: Limit[]): Pick<Account, 'level' | 'verdict'> {
  const percents = limits.flatMap(l => l.percent ?? [])
  if (!percents.length) return { level: 'unknown', verdict: 'Limits not known' }
  const most = Math.max(...percents)
  const of = level('memory', most) // red and yellow begin where they do for a machine's memory
  if (most < 100) return { level: of, verdict: { good: 'Room left', warn: 'Filling up', crit: 'Almost used up' }[of] }
  const until = limits.findLast(l => l.percent !== undefined && l.percent >= 100)!.words.replace(/^starts again/, 'until')
  return { level: of, verdict: `Used up${until && ` ${until}`}` }
}
