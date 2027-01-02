// The Claude accounts that one's own sessions use, and how near each is to its limits. Nobody else is told
// any of it: it comes from the details, which only the person of a session has.
import { level } from '../../contract/load.ts'
import type { Details } from '../../contract/report.ts'
import type { WallSession } from '../../server/wall.ts'
import { keyOf } from './place.ts'
import { again, byTime } from './time.ts'

// percent: undefined where it is not known, and 0 where the end has passed and nothing newer is known.
// lead, strong, tail: what is said of it, as one sentence, of which a part can be empty. at: when it was read
// last, where that says how old the number is.
export type Limit = { label: string; percent?: number; lead: string; strong: string; tail: string; at?: string }
// using: how many of the sessions run. nearest: of all accounts, to what stops all work on it. unnamed: its
// limits are known, and not whose they are. apart: what tells it from another that reads the same.
export type Account = {
  key: string; name: string; plan?: string; sessions: WallSession[]; using: number; working: number
  limits: Limit[]; level: 'good' | 'warn' | 'crit' | 'unknown'; verdict: string
  nearest?: true; unnamed?: true; apart?: string
}

export const inWords = ({ lead, strong, tail }: Limit): string => [lead, strong].filter(Boolean).join(' ') + tail

type Given = NonNullable<Details['limits']>[number]
type Reading = Given & { at: string }

const MINUTE = 60_000
const [HOURS, DAYS, BUDGET] = ['5 hours', '7 days', 'Budget']
const names = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

// The model of a limit that holds for one alone: some have seven days of their own.
const modelOf = (name: string): string | undefined => {
  const model = /^7d-(.+)$/.exec(plain(name))?.[1]
  return model && `${model[0]!.toUpperCase()}${model.slice(1)}`
}
// The status line says "5h", and another reporter may say "5 h".
const plain = (name: string): string => name.replace(/\s+/g, '').toLowerCase()

export function labelOf(name: string): string {
  const key = plain(name)
  if (key === '5h') return HOURS
  if (key === '7d') return DAYS
  if (key === 'usage' || key === 'spend') return BUDGET
  const model = modelOf(name)
  return model ? `${DAYS}, ${model}` : name
}

// The order of the bars: it is never that of the numbers.
const RANK = [HOURS, DAYS, BUDGET]
const rank = (label: string) => RANK.includes(label) ? RANK.indexOf(label) : label.startsWith(`${DAYS}, `) ? 3 : 4

// "$42.42 / $500.00 monthly": what is spent, of how much, and for how long that is. It says no day on which
// it starts again, and none is made up.
function budgetIn(note = ''): { spent: string; all: string; period: string } | undefined {
  const [, sign, spent, , all, period = ''] = /^(.*?)([\d.]+) \/ (.*?)([\d.]+)( \w+)?$/.exec(note) ?? []
  if (spent === undefined || all === undefined) return
  const whole = (amount: string) => `${sign}${Math.floor(Number(amount))}`
  return { spent: whole(spent), all: whole(all), period }
}

const readAt = (s: WallSession): string => s.details!.limitsAt ?? s.lastSeen

// Two sessions can tell of one end with a few seconds between, and that is one end.
const sameEnd = (a: string, b: string): boolean => Math.abs(byTime(a, b)) < MINUTE

// The end of a limit that a session tells, while it lies ahead.
function endAhead(s: WallSession, label: string, now: string): string | undefined {
  const end = s.details!.limits?.find(l => labelOf(l.name) === label)?.resetsAt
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

// What stops all work on an account: its five hours and its seven days, and the budget of an Enterprise seat,
// or of an account without a plan, that has neither. The week of one model, or money beside the plan, can be
// used up and the rest goes on.
const decides = (label: string, all: string[], plan?: string): boolean => label === HOURS || label === DAYS
  || (label === BUDGET && (!plan || isSeat(plan)) && !all.includes(HOURS) && !all.includes(DAYS))

type Known = Limit & { decides: boolean; end?: string }

function limitsOf(sessions: WallSession[], plan: string | undefined, now: string): Known[] {
  const readings = new Map<string, Reading[]>()
  for (const s of sessions) for (const limit of s.details!.limits ?? []) {
    const label = labelOf(limit.name)
    readings.set(label, [...readings.get(label) ?? [], { ...limit, at: readAt(s) }])
  }
  // These two keep their places while one is not known. A seat that has a budget alone has neither.
  if (readings.has(HOURS) || readings.has(DAYS))
    for (const label of [HOURS, DAYS]) if (!readings.has(label)) readings.set(label, [])
  const labels = [...readings.keys()].sort((a, b) => rank(a) - rank(b) || names.compare(a, b))
  return labels.map(label => limitOf(label, readings.get(label)!, decides(label, labels, plan), now))
}

function limitOf(label: string, readings: Reading[], decides: boolean, now: string): Known {
  if (!readings.length) return { label, decides, lead: label, strong: '', tail: ', not known' }
  const held = holding(readings, now)
  const { name, percent, note, resetsAt: end } = held[0]!
  const known = { label, decides, ...(end !== undefined && { end }) }
  const when = end && again(end, now)
  if (end !== undefined && byTime(end, now) <= 0)
    return { ...known, percent: 0, lead: label, strong: '', tail: `, free again since ${when}` }

  const read = { ...known, percent, at: held.map(r => r.at).sort(byTime).at(-1)! }
  const full = percent >= 100 && !decides // it says so itself, since the verdict does not
  const budget = label === BUDGET && budgetIn(note)
  // An amount says by itself what it is.
  if (budget) {
    const starts = when && (full ? ` until ${when}` : `, starts again ${when}`)
    return {
      ...read, lead: '', strong: `${budget.spent} of ${budget.all}`,
      tail: `${budget.period}${full ? ', used up' : ''}${starts ?? ''}`,
    }
  }
  if (full) return { ...read, lead: modelOf(name) ?? label, strong: 'used up', tail: when ? ` until ${when}` : '' }
  return { ...read, lead: label, strong: `${Math.floor(percent)}%`, tail: when ? `, starts again ${when}` : '' }
}

// A seat of an Enterprise has a budget for the month alone, and its amount comes only where a person asks for it.
export const isSeat = (plan = ''): boolean => /enterprise/i.test(plan)
export const lacksAmount = (plan: string | undefined, labels: string[]): boolean => isSeat(plan) && !labels.includes(BUDGET)

// Which sessions stand on one card, by the key of the card. The reporter says whose a session is only where
// it is certain. But the end of its seven days is an account's own, so a session without an account belongs
// to the one with the same end. What is left stands by its end, or, where it has a budget and nothing else,
// by the size of that. An end that has passed puts nothing together. Without a key a session has no card.
function keysOf(own: WallSession[], now: string): Map<WallSession, string | undefined> {
  const named = own.filter(s => s.details!.accountId)
  const told = (label: string) => own.flatMap(s => endAhead(s, label, now) ?? []).sort(byTime)
  const ends = { [HOURS]: told(HOURS), [DAYS]: told(DAYS) }
  // Of ends that are one, the earliest stands for all.
  const keyOfEnd = (label: string, end: string) => `end ${label} ${ends[label]!.find(e => sameEnd(e, end))}`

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
    const only = limits.length > 0 && limits.every(l => labelOf(l.name) === BUDGET
      && (l.resetsAt === undefined || byTime(l.resetsAt, now) > 0))
    const budget = only && budgetIn(limits[0]!.note)
    if (budget) return [s, `budget ${budget.all}${budget.period}`]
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
  if (key.startsWith('budget ')) return key.slice('budget '.length)
  for (const [label, words] of [[DAYS, 'seven days end'], [HOURS, 'five hours end']]) {
    const end = limits.find(l => l.label === label)?.end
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
  const limits = limitsOf(sessions, plan, now)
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
  // Work goes on when the last of those that are full has started again.
  const ends = deciding.filter(l => l.percent! >= 100).map(l => l.end)
  const last = ends.every(end => end !== undefined) && ends.sort(byTime).at(-1)
  return { level: of, verdict: `Used up${last ? ` until ${again(last, now)}` : ''}` }
}

// The account that these sessions were on, by their keys: it can have got a name since, or another end. Where
// they have parted, it is the one with most of them.
export function found(accounts: Account[], held: ReadonlySet<string>): Account | undefined {
  const count = (a: Account) => a.sessions.filter(s => held.has(keyOf(s))).length
  const all = accounts.filter(a => count(a) > 0)
  return all.length ? all.reduce((a, b) => count(b) > count(a) ? b : a) : undefined
}
