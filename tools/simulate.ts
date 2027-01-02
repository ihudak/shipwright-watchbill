// Stands in for the reporters of a whole desk, changing as time goes by: the 25 sessions on 4 machines of
// docs/superpowers/specs/mockups/live-views.html, or 17 on two screens, most of them in containers. It is
// a client like any other: HTTP with an API key, and every report one that the contract allows.
//   npm run simulate -- --server <url> --key <key>     (the key also from WATCHBILL_KEY)
//     [--wall mockup|screens] [--names all|some|none] [--scope everything|work]
//     [--every <seconds>] [--seed <n>] [--once]
import { randomInt, randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import { level } from '../contract/load.ts'
import { isAllowed, type ProjectRef, type Report, type ReportedSession, type State } from '../contract/report.ts'

export type Settings = {
  wall?: 'mockup' | 'screens'; names: 'all' | 'some' | 'none'; scope: 'everything' | 'work'; seed: number
}

// Made up, as is everything here: the ids and keys only look random.
const HOME = 'https://home.example.com'
const TEAM = 'https://watch.example.com'
const PROJECTS = {
  Lantern: { id: '7d2f8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b01', name: 'Lantern', key: 'wbp_example-lantern', servers: [HOME] },
  Orchard: { id: '3f2b8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b10', name: 'Orchard', key: 'wbp_example-orchard', servers: [TEAM, HOME] },
  Bookstore: { id: '9a1c5e7d-2b4f-4c8a-8e3d-6f0b2a9d1c52', name: 'Bookstore', key: 'wbp_example-bookstore', servers: [TEAM, HOME] },
} satisfies Record<string, ProjectRef>
type ProjectName = keyof typeof PROJECTS

// The Claude accounts. five, seven: how much of the limits of these hours and days is used at the start.
const ACCOUNTS = {
  Personal: { who: { accountId: '1f6b0c9d2e7a4583', account: 'Ana', plan: 'Max' }, five: 62, seven: 81 },
  Team: { who: { accountId: '8a40e7135bd2c69f', account: 'Ana', organization: 'Orchard Ltd', plan: 'Team' }, five: 34, seven: 47 },
  Enterprise: { who: { accountId: 'c2d95e8f01b6a734', account: 'Ana', organization: 'Bookstore Ltd', plan: 'Enterprise' } },
}
type PlanName = keyof typeof ACCOUNTS | '' // empty: the reporter cannot tell which

const GB = 2 ** 30
// What a container says of itself, whatever its machine runs.
const UBUNTU = 'Ubuntu 24.04'
type Machine = {
  name: string; os: string; arch: string; cores: number; gb: number; diskGb: number
  cpu: number; memory: number; disk: number
  sessions: number // the memory in GB that they take together
  leaves?: true // its own reporter says goodbye at once, and its containers go on
}
// Where a session sits, and what it does at the start. named: by a person, so that it has a place. silent:
// its container reports once and is heard of no more, as one that was cut off.
type Seat = {
  machine: number; screen: number; desktop: number; part: number; named: boolean
  state: State; project: ProjectName | ''; epic: string; command: string; summary: string
  minutes: number; context: number; plan: PlanName; reason?: string; repo: string; folder: string
  container?: { name: string; silent?: true }
}
// most, least: how many sessions wait for their person in each of these states.
type Plan = { machines: Machine[]; seats: Seat[]; most: Record<'needs-you' | 'done' | 'stopped', number>; least: Plan['most'] }

// The repository in which the sessions of a project work. A session of no project has the last part of
// its folder in its place.
const REPOS: Record<ProjectName, string[]> = {
  Lantern: ['lantern-firmware'], Orchard: ['orchard-app'], Bookstore: ['bookstore-api', 'bookstore-web'],
}
const LOOSE = ['notes', 'dotfiles', 'scripts']
// One that was started in one repository and makes its changes in another.
const ELSEWHERE = { i: 13, folder: 'bookstore-api' }
const MACHINES: Machine[] = [
  { name: 'workstation', os: 'openSUSE Tumbleweed', arch: 'x86_64', cores: 24, gb: 64, diskGb: 1843, cpu: 58, memory: 71, disk: 62, sessions: 8 },
  { name: 'macbook', os: 'macOS 15.4', arch: 'arm64', cores: 12, gb: 36, diskGb: 926, cpu: 91, memory: 94, disk: 81, sessions: 9 },
  { name: 'mini', os: 'macOS 15.4', arch: 'arm64', cores: 10, gb: 24, diskGb: 460, cpu: 74, memory: 83, disk: 55, sessions: 8 },
  { name: 'homeserver', os: 'Debian 13', arch: 'x86_64', cores: 16, gb: 64, diskGb: 3722, cpu: 22, memory: 38, disk: 84, sessions: 5 },
]

// The one in a container beside workstation, whose card has two reporters. It turns grey after two
// minutes, as in the mockup.
const IN_CONTAINER = 8

// machine, desktop, part, state, project, Epic, command, summary, minutes in that state, context %, plan,
// and why it waits or stopped. The summaries stand for what a person types as the session's name.
type Row = [number, number, number, State, ProjectName | '', string, string, string, number, number, PlanName, string?]
const ROWS: Row[] = [
  [0, 1, 1, 'needs-you', 'Lantern', 'LAMP-4-05', 'design', 'Export of reading lists', 12, 83, 'Personal', 'Asks which of two interfaces to keep'],
  [0, 1, 2, 'working', 'Lantern', 'LAMP-6-03', 'implement', 'Writing the tests for group 2', 4, 38, 'Personal'],
  [0, 1, 3, 'working', 'Lantern', 'LAMP-6-01', 'conformance', 'Tracing requirement 14 of 22', 9, 44, 'Personal'],
  [0, 2, 1, 'done', '', '', '', 'Superpowers brainstorming', 31, 91, 'Personal'],
  [0, 2, 2, 'working', '', '', '', 'Dotfiles clean-up', 2, 27, 'Personal'],
  [0, 3, 1, 'working', 'Orchard', 'ORCH-010-02', 'implement', 'Onboarding screens, group 3', 15, 70, 'Team'],
  [0, 3, 2, 'needs-you', 'Orchard', 'ORCH-020-01', 'specify', 'Reminders by e-mail', 3, 35, 'Team', 'Wants permission to run a command'],
  [0, 3, 3, 'done', 'Orchard', 'ORCH-021-04', 'design', 'Design pushed, pull request open', 48, 66, 'Team'],
  [0, 4, 1, 'working', '', '', '', 'Notes clean-up', 120, 12, 'Personal'],
  [1, 1, 1, 'working', 'Orchard', 'ORCH-010-03', 'fix', 'Failing login test', 6, 49, 'Team'],
  [1, 1, 2, 'working', 'Orchard', 'ORCH-022-01', 'implement', 'Building the session list', 22, 97, 'Team'],
  [1, 1, 3, 'stopped', 'Orchard', 'ORCH-020-03', 'design', 'Quiet hours', 37, 58, 'Team', 'Usage limit'],
  [1, 2, 1, 'working', 'Orchard', 'ORCH-021-01', 'scan', 'Security scan, 3 of 9 parts', 18, 41, 'Team'],
  [1, 2, 2, 'working', 'Bookstore', 'BOOK-1-02', 'implement', 'Back-in-stock e-mail', 7, 33, 'Enterprise'],
  [1, 3, 1, 'done', 'Bookstore', 'BOOK-1-01', 'conformance', 'Passed, 18 of 18', 65, 47, 'Enterprise'],
  [2, 1, 1, 'working', 'Bookstore', 'BOOK-2-01', 'epics', 'Drafting Epic 4 of 7', 5, 29, 'Enterprise'],
  [2, 1, 2, 'needs-you', 'Bookstore', 'BOOK-2', 'create-ard', 'Gift cards', 26, 55, 'Enterprise', 'Asks to accept a risk'],
  [2, 2, 1, 'working', 'Lantern', 'LAMP-3-02', 'specify', 'Reading the parent PRD', 1, 18, 'Personal'],
  [2, 2, 2, 'working', 'Lantern', 'LAMP-3-04', 'design', 'Threat review', 11, 63, 'Personal'],
  [2, 2, 3, 'done', 'Lantern', 'LAMP-3-01', 'implement', 'All tests pass, pull request open', 15, 71, 'Personal'],
  [2, 3, 1, 'working', '', '', '', 'Trying a new terminal theme', 3, 3, ''],
  [3, 1, 1, 'working', 'Orchard', 'ORCH-010-05', 'implement', 'API for reminders', 13, 46, 'Team'],
  [3, 1, 2, 'working', 'Orchard', 'ORCH-010-06', 'implement', 'Database migration', 8, 51, 'Team'],
  [3, 2, 1, 'done', '', '', '', 'Weekly report script', 20, 22, 'Personal'],
  [3, 2, 2, 'working', 'Lantern', 'LAMP-1-01', 'specify', 'Second review round', 10, 57, 'Personal'],
]

const MOCKUP: Plan = {
  machines: MACHINES,
  most: { 'needs-you': 3, done: 5, stopped: 1 },
  least: { 'needs-you': 1, done: 2, stopped: 0 },
  seats: ROWS.map((row, i) => {
    const [machine, desktop, part, state, project, epic, command, summary, minutes, context, plan, reason] = row
    const repos = project ? REPOS[project] : LOOSE
    const repo = repos[i % repos.length]!
    return {
      machine, screen: 1, desktop, part, named: true, state, project, epic, command, summary, minutes, context, plan, reason,
      repo, folder: `/home/you/dev/${i === ELSEWHERE.i ? ELSEWHERE.folder : repo}`,
      ...(i === IN_CONTAINER && { container: { name: 'notes-48213', silent: true } }),
    }
  }),
}

// The wall of a real desk: two machines with work in containers, each a clone of its own, on two screens of
// two desktops; and one session that nobody has given a place.
// machine, place, state, project, Epic, command, summary, minutes in that state, context %, folder, and why
// it waits. The folders in /workspace are those of containers.
type ScreensRow = [number, string, State, ProjectName | '', string, string, string, number, number, string, string?]
const SCREENS_ROWS: ScreensRow[] = [
  [0, 'S1D1P1', 'done', '', '', '', 'Watchbill', 17, 41, '/home/you/dev/tools'],
  [0, 'S1D1P2', 'done', '', '', '', 'Weekly report script', 1500, 3, '/home/you/dev/scripts'],
  [0, 'S1D1P3', 'done', '', '', '', 'Bookstore Dispatcher', 1450, 30, '/workspace/bookstore-api-1'],
  [0, 'S1D2P1', 'working', '', '', '', 'Tools', 39, 55, '/home/you/dev/tools'],
  [0, 'S1D2P4', 'working', 'Lantern', 'LAMP-6-01', 'implement', 'LAMP-6', 24, 97, '/workspace/lantern-firmware-3'],
  [0, 'S2D1P1', 'done', 'Bookstore', 'BOOK-012-04', 'update-spec', 'Bookstore API 2', 14, 48, '/workspace/bookstore-api-2'],
  [0, 'S2D1P2', 'done', 'Bookstore', 'BOOK-012-05', 'update-spec', 'Bookstore API 3', 4, 37, '/workspace/bookstore-api-3'],
  [0, 'S2D1P3', 'done', 'Bookstore', 'BOOK-012-07', 'design', 'Bookstore API 4', 190, 88, '/workspace/bookstore-api-4'],
  [0, 'S2D2P1', 'done', 'Bookstore', 'BOOK-013-02', 'design', 'Bookstore Mobile 1', 7, 52, '/workspace/bookstore-app-1'],
  [0, 'S2D2P2', 'working', 'Bookstore', 'BOOK-013-06', 'design', 'Bookstore Mobile 2', 5, 29, '/workspace/bookstore-app-2'],
  [0, 'S2D2P3', 'done', '', '', '', 'Bookstore Admin 1', 130, 18, '/workspace/bookstore-web-1'],
  [1, 'S1D1P1', 'done', 'Orchard', 'ORCH-014-03', 'design', 'Orchard Server 1', 5, 44, '/workspace/orchard-server-1'],
  [1, 'S1D1P2', 'done', '', '', '', 'Orchard Server 2', 185, 12, '/workspace/orchard-server-2'],
  [1, 'S1D1P3', 'working', 'Orchard', 'ORCH-014-08', 'design', 'Orchard Server 3', 18, 66, '/workspace/orchard-server-3'],
  [1, 'S1D2P2', 'needs-you', 'Orchard', 'ORCH-015-01', 'update-spec', 'Orchard Mobile 2', 5, 58, '/workspace/orchard-mobile-2', 'Has a question'],
  [1, 'S1D2P3', 'working', 'Orchard', 'ORCH-014-11', 'design', 'Orchard Admin 1', 19, 39, '/workspace/orchard-admin-1'],
  [2, '', 'done', '', '', '', 'Trying a new terminal theme', 11_600, 64, '/Users/you/dev/dotfiles/terminal'],
]
const SCREENS: Plan = {
  machines: [
    { name: 'workstation', os: 'openSUSE Tumbleweed', arch: 'x86_64', cores: 16, gb: 125, diskGb: 1843, cpu: 9, memory: 22, disk: 12, sessions: 2 },
    { name: 'homeserver', os: 'Debian 13', arch: 'x86_64', cores: 12, gb: 62, diskGb: 931, cpu: 4, memory: 22, disk: 16, sessions: 0, leaves: true },
    { name: 'macbook', os: 'macOS 15.4', arch: 'arm64', cores: 10, gb: 32, diskGb: 926, cpu: 19, memory: 69, disk: 17, sessions: 1 },
  ],
  most: { 'needs-you': 2, done: 11, stopped: 1 },
  least: { 'needs-you': 1, done: 7, stopped: 0 },
  seats: SCREENS_ROWS.map(([machine, place, state, project, epic, command, summary, minutes, context, folder, reason], i) => {
    const [screen = 0, desktop = 0, part = 0] = (place.match(/\d+/g) ?? []).map(Number)
    const last = folder.split('/').at(-1)!
    return {
      machine, screen, desktop, part, named: place !== '', state, project, epic, command, summary, minutes, context,
      plan: last === 'terminal' ? '' : project === 'Bookstore' || last === 'orchard-admin-1' ? 'Enterprise' : project ? 'Team' : 'Personal',
      reason, folder, repo: last === 'terminal' ? 'dotfiles' : last.replace(/-\d$/, ''),
      ...(folder.startsWith('/workspace/') && { container: { name: `${last}-${48213 + i}` } }),
    }
  }),
}
const PLANS = { mockup: MOCKUP, screens: SCREENS }

// What comes after a command that is done, and what the next one says while it works.
const NEXT: Record<string, string> = {
  'create-ard': 'epics', epics: 'specify', specify: 'design', 'update-spec': 'design', design: 'implement', implement: 'conformance',
  conformance: 'specify', fix: 'implement', scan: 'fix',
}
const WORKING: Record<string, string> = {
  'create-ard': 'Weighing the options', scan: 'Security scan, 1 of 9 parts',
  epics: 'Drafting Epic 1 of 6', specify: 'Reading the parent PRD', 'update-spec': 'Reading the notes', design: 'Comparing two interfaces',
  implement: 'Writing the tests for group 1', conformance: 'Tracing requirement 1 of 22', fix: 'Looking for the cause',
}
// Sessions without a command.
const CHORES = ['Superpowers brainstorming', 'Dotfiles clean-up', 'Weekly report script', 'Trying a new terminal theme']
const DONE: Record<string, string> = {
  specify: 'Specification pushed, pull request open', design: 'Design pushed, pull request open',
  implement: 'All tests pass, pull request open', conformance: 'Passed, 18 of 18',
}

// The states that wait for their person. comes and goes: the chance in a round that one begins to wait, or
// goes on working. why: the reasons; what is done needs none.
const WAITING = [
  { state: 'needs-you', comes: 0.12, goes: 0.07, why: [
    'Asks which of two interfaces to keep', 'Wants permission to run a command', 'Asks to accept a risk', 'Waits for an answer',
  ] },
  { state: 'done', comes: 0.1, goes: 0.05, why: [] },
  { state: 'stopped', comes: 0.02, goes: 0.03, why: ['Usage limit', 'Error from the API'] },
] as const

type Limits = NonNullable<NonNullable<ReportedSession['details']>['limits']>

const MINUTE = 60_000
const ENDS_REPEATED = 10 * MINUTE
const iso = (time: number) => new Date(time).toISOString()

type Slot = Seat & {
  i: number; since: number; started: number; commandStarted: number
  tokensOut: number; cost: number; linesAdded: number; linesRemoved: number
  away?: { how: 'closed' | 'crashed'; at: number; back: number } // back: the round in which it returns
}

// Numbers from 0 to 1 that the same seed gives again (mulberry32).
function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// next: the reports of the next round, one for each reporter that speaks in it.
export function createSimulation({ wall = 'mockup', names, scope, seed }: Settings) {
  const { machines, seats, most, least } = PLANS[wall]
  const rng = random(seed)
  const chance = (p: number) => rng() < p
  const pick = <T>(all: readonly T[]): T => all[Math.floor(rng() * all.length)]!
  const reporters = machines.map(() => randomUUID())
  const inContainers = seats.map(() => randomUUID()) // one for each seat that has a container
  const loads = machines.map(({ cpu, memory, disk }) => ({ cpu, memory, disk }))
  let slots: Slot[] = []
  let begun = 0
  let round = 0

  const begin = (now: number): Slot[] => seats.map((seat, i) => ({
    ...seat, i,
    since: now - seat.minutes * MINUTE, started: now - Math.max(300 - i * 3, seat.minutes + 60) * MINUTE,
    commandStarted: now - (seat.minutes + 35) * MINUTE,
    tokensOut: (10 + i) * 1000, cost: 1.7 + i * 1.13,
    linesAdded: 40 + i * 17, linesRemoved: 6 + i * 3,
  }))

  function setState(slot: Slot, state: State, now: number, reason?: string): void {
    Object.assign(slot, { state, reason, since: now })
  }

  const working = (slot: Slot): string => slot.command ? WORKING[slot.command]! : pick(CHORES)

  // A session that was done takes the next command, and after the last one the next Epic.
  function goOn(slot: Slot, now: number): void {
    if (slot.state === 'done') {
      if (slot.command === 'conformance')
        slot.epic = slot.epic.replace(/\d+$/, n => String(Number(n) + 1).padStart(n.length, '0'))
      slot.command = NEXT[slot.command] ?? ''
      slot.commandStarted = now
      slot.summary = working(slot)
    }
    setState(slot, 'working', now)
  }

  // Counts in a summary go up, and begin again after the last.
  function progress(slot: Slot): void {
    slot.summary = slot.summary
      .replace(/(\d+) of (\d+)/, (_, n, all) => `${Number(n) % Number(all) + 1} of ${all}`)
      .replace(/group (\d+)/, (_, n) => `group ${Number(n) % 6 + 1}`)
  }

  function change(now: number): void {
    for (const [i, load] of loads.entries()) {
      const base = machines[i]!
      for (const kind of ['cpu', 'memory', 'disk'] as const) {
        const value = load[kind] + Math.floor(rng() * 3) - 1
        // Near the mockup's value, and in its color. Memory moves less, or the verdict would change.
        const near = Math.abs(value - base[kind]) <= (kind === 'cpu' ? 5 : 2)
        if (near && value > 0 && level(kind, value) === level(kind, base[kind])) load[kind] = value
      }
    }

    for (const slot of slots) {
      if (slot.away && slot.away.back <= round) {
        // After a crash the session is taken up again. After closing, a new one starts in its place.
        if (slot.away.how === 'closed') {
          Object.assign(slot, { started: now, commandStarted: now, context: 8, tokensOut: 2000,
            cost: 0.2, linesAdded: 0, linesRemoved: 0, summary: working(slot) })
          setState(slot, 'working', now)
        }
        delete slot.away
      }
      if (slot.away || slot.state !== 'working' || !chance(0.15)) continue
      progress(slot)
      slot.context = slot.context >= 97 ? 20 : slot.context + 1 // full: it is compacted
      slot.tokensOut += 700
      slot.cost += 0.11
      slot.linesAdded += 7
      slot.linesRemoved += 2
    }

    const here = slots.filter(s => !s.away && !s.container?.silent)
    for (const { state, comes, goes, why } of WAITING) {
      const waiting = here.filter(s => s.state === state)
      if (waiting.length > least[state] && chance(goes)) goOn(pick(waiting), now)
      else if (waiting.length < most[state] && chance(comes)) {
        const slot = pick(here.filter(s => s.state === 'working'))
        if (state === 'done') slot.summary = DONE[slot.command] ?? slot.summary
        // A seat of an Enterprise has no limit that starts again in some hours.
        setState(slot, state, now, pick<string>(slot.plan === 'Enterprise' ? why.slice(-1) : why))
      }
    }

    const away = slots.filter(s => s.away)
    if (away.length < 2 && chance(0.02)) {
      const slot = pick(here.filter(s => s.state === 'working'))
      const how = chance(0.3) && !away.some(s => s.away!.how === 'crashed') ? 'crashed' : 'closed'
      slot.away = { how, at: now, back: round + 12 + Math.floor(rng() * 24) }
    }
  }

  // What an account has used, which all its sessions tell alike. It grows until the limit starts again, and
  // where one of them has stopped at it, it is full.
  function limitsOf(plan: keyof typeof ACCOUNTS, now: number): Limits {
    const minutes = (now - begun) / MINUTE
    if (plan === 'Enterprise') {
      const spent = Math.min(999, 425 + minutes / 20)
      return [{ name: 'usage', window: 'month', percent: spent / 10, spent: Number(spent.toFixed(2)), budget: 1000, currency: 'EUR' }]
    }
    const { five, seven } = ACCOUNTS[plan]
    // The first five hours end 116 minutes after the start, and the first seven days three days after it.
    const limit = (length: number, left: number, used: number, window: '5h' | '7d'): Limits[number] => {
      const n = Math.max(0, Math.ceil((minutes - left) / length))
      const inThis = n ? minutes - left - (n - 1) * length : minutes
      return {
        name: window, window, percent: Math.min(99, (n ? 0 : used) + inThis * 60 / length / 10),
        resetsAt: iso(begun + (left + n * length) * MINUTE),
      }
    }
    const hours = limit(300, 116, five, '5h')
    if (slots.some(s => s.plan === plan && s.reason === 'Usage limit')) hours.percent = 100
    return [hours, limit(7 * 24 * 60, 3 * 24 * 60, seven, '7d')]
  }

  // Most sessions are compacted near 1,000,000 tokens, and those on one machine near 400,000, since somebody
  // forgot to set it there. Some are not by themselves, and of some nobody knows it, as where Claude Code is an
  // older one: the percentage is then one of the whole window.
  function contextOf({ i, context, machine }: Slot): NonNullable<ReportedSession['details']> {
    const window = 1_000_000
    const forgotten = machines[machine]!.name === 'homeserver'
    const more = forgotten ? { compactAt: 400_000, autoCompact: true }
      : i % 7 === 0 ? { autoCompact: false } : i % 7 === 5 ? {} : { compactAt: window, autoCompact: true }
    return { contextPercent: context, contextWindow: window, tokensIn: context * (more.compactAt ?? window) / 100, ...more }
  }

  const placed = ({ machine, desktop, i, named }: Slot): boolean => named && (names === 'all'
    || (names === 'some' && (machine === 0 ? i !== 4 && i !== IN_CONTAINER : machine === 1 && desktop === 1)))

  function session(slot: Slot, now: number): ReportedSession {
    const { i, state, project, epic, command, plan, repo, folder, reason } = slot
    const work = scope === 'work'
    // Where nobody named the session, the text is the title that Claude made up, and no summary.
    const named = placed(slot)
    const order = `P${slot.part} ${slot.summary}`
    return {
      id: idOf(i), kind: 'interactive', state, since: iso(slot.since), startedAt: iso(slot.started),
      summary: named ? slot.summary : '',
      ...(project && { project: PROJECTS[project].id }),
      repo,
      ...(epic && { epic: { key: epic } }),
      ...(command && {
        command: { name: command, works: true, startedAt: iso(slot.commandStarted),
          ...(state === 'done' && { endedAt: iso(slot.since) }) },
      }),
      ...(!work && reason !== undefined && { reason }),
      ...(!work && named && { place: { screen: slot.screen, desktop: slot.desktop, order } }),
      ...(!work && {
        details: {
          folder,
          repo,
          ...(epic && { addedFolders: ['/home/you/dev/specs'], branch: `${command}/${epic}` }),
          linesAdded: slot.linesAdded, linesRemoved: slot.linesRemoved,
          uncommittedAdded: i * 4, uncommittedRemoved: i,
          ...contextOf(slot),
          tokensOut: slot.tokensOut, costUsd: slot.cost,
          ...(i % 4 === 3 ? { model: 'Sonnet 5.6', effort: 'medium' } : { model: 'Opus 5.6', effort: 'high' }), thinking: true,
          ...(plan && { ...ACCOUNTS[plan].who, limits: limitsOf(plan, now), limitsAt: iso(now - i % 5 * 40_000) }),
          claudeVersion: '2.1.358', shipwrightVersion: '1.212.1', runningMs: now - slot.started,
          ...(named ? { name: `S${slot.screen}D${slot.desktop}${order}` } : { title: slot.summary }),
        },
      }),
    }
  }

  const toTeam = ({ project }: Seat): boolean => project === 'Orchard' || project === 'Bookstore'

  function report(id: string, machine: number, own: Slot[], now: number, container?: string): Report {
    const told = scope === 'work' ? own.filter(toTeam) : own
    const sessions = told.filter(s => !s.away).map(s => session(s, now))
    const ended = told.flatMap(s => s.away && now - s.away.at < ENDS_REPEATED
      ? [{ id: idOf(s.i), how: s.away.how, at: iso(s.away.at) }] : [])
    const used = new Set(told.map(s => s.project))
    const { name, os, arch, cores, gb, diskGb, sessions: memory, leaves } = machines[machine]!
    return {
      v: 1,
      reporter: { id, seq: round, version: '0.1.0', scope, ...(leaves && !container && { bye: true as const }) },
      ...(scope === 'everything' && {
        machine: {
          name, os: container ? UBUNTU : os, arch, cores, memoryBytes: gb * GB, diskBytes: diskGb * GB,
          load: { ...loads[machine]!, seenFrom: 'host' as const, sessionsMemoryBytes: (container ? 0.5 : memory) * GB },
          ...(container && { container: { name: container, version: '0.11.0', mode: 'restricted', cpus: 4, memoryBytes: 8 * GB } }),
        },
      }),
      projects: scope === 'work'
        ? [PROJECTS.Orchard, PROJECTS.Bookstore].map(({ servers: _, ...rest }) => rest)
        : Object.values(PROJECTS).filter(p => used.has(p.name as ProjectName)),
      sessions,
      ended,
    }
  }

  return {
    next(now: number): Report[] {
      if (++round === 1) {
        begun = now
        slots = begin(now)
      } else change(now)
      const contained = (silent: boolean) => slots
        .filter(s => s.container && !!s.container.silent === silent && (scope === 'everything' || toTeam(s)))
        .map(s => report(inContainers[s.i]!, s.machine, [s], now, s.container!.name))
      return [
        // First, so that the load of the machine's own reporter is the newest.
        ...(round === 1 ? contained(true) : []),
        ...reporters.flatMap((id, i) => machines[i]!.leaves && round > 1 ? []
          : [report(id, i, slots.filter(s => s.machine === i && !s.container), now)]),
        ...contained(false),
      ]
    },
  }
}

// The same in every run, so that a new run takes over the sessions of the one before.
const idOf = (i: number) => `0f3a77c1-1d2e-4a5b-8c6d-${String(i).padStart(12, '0')}`

// What ends the program with one plain line.
class Stop extends Error {
  code: number
  constructor(message: string, code = 2) {
    super(message)
    this.code = code
  }
}

function options(args: string[], env: NodeJS.ProcessEnv) {
  const parse = () => parseArgs({
    args,
    options: {
      server: { type: 'string' }, key: { type: 'string' }, wall: { type: 'string', default: 'mockup' },
      names: { type: 'string', default: 'all' },
      scope: { type: 'string', default: 'everything' }, every: { type: 'string', default: '5' },
      seed: { type: 'string' }, once: { type: 'boolean', default: false },
    },
  }).values
  let values: ReturnType<typeof parse>
  try {
    values = parse()
  } catch (error) {
    // The first sentence. Some of these messages have more of them, each on a line of its own.
    throw new Stop((error as Error).message.split(/\.\s|\n/)[0]!)
  }
  const { server, wall, names, scope, once } = values
  const key = values.key ?? env.WATCHBILL_KEY?.trim()
  const every = Number(values.every)
  const seed = values.seed === undefined ? randomInt(2 ** 31) : Number(values.seed)
  if (!server) throw new Stop('The server is missing: give --server <address>')
  if (!['http:', 'https:'].includes(URL.parse(server)?.protocol ?? ''))
    throw new Stop('--server has to be an http or https address')
  if (!key) throw new Stop('The key is missing: give --key or set WATCHBILL_KEY')
  // Anything else could not be sent in a header.
  if (!/^[!-~]+$/.test(key)) throw new Stop('The server refused the key')
  if (wall !== 'mockup' && wall !== 'screens') throw new Stop('--wall has to be mockup or screens')
  if (names !== 'all' && names !== 'some' && names !== 'none') throw new Stop('--names has to be all, some or none')
  if (scope !== 'everything' && scope !== 'work') throw new Stop('--scope has to be everything or work')
  // Shorter shows nothing more and counts against the key's limit. Longer, and sessions turn grey between rounds.
  if (!(every >= 3 && every <= 60)) throw new Stop('--every has to be from 3 to 60 seconds')
  if (!Number.isSafeInteger(seed)) throw new Stop('--seed has to be a whole number')
  return { server: new URL(server), key, wall, names, scope, every, seed, once } as const
}

async function send(server: URL, key: string, report: Report): Promise<void> {
  if (!isAllowed(report)) throw new Stop('The simulator made a report that the contract does not allow', 1)
  let answer: Response
  try {
    answer = await fetch(new URL('/api/v1/report', server), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify(report),
      redirect: 'manual', // the key goes to no other address
      signal: AbortSignal.timeout(10_000),
    })
  } catch {
    throw new Stop(`Cannot reach ${server.origin}`, 1)
  }
  if (answer.status === 401) throw new Stop('The server refused the key')
  if (!answer.ok) throw new Stop(`The server answered ${answer.status} to a report`, 1)
}

async function main(): Promise<void> {
  const { server, key, every, once, ...settings } = options(process.argv.slice(2), process.env)
  const simulation = createSimulation(settings)
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.on(signal, () => {
      console.log('Stopped without a goodbye: the sessions turn grey in two minutes')
      process.exit(0)
    })
  if (!once) console.log(`Reporting to ${server.origin} every ${every} s. Ctrl-C stops.`)
  for (let round = 1; ; round++) {
    const reports = simulation.next(Date.now())
    try {
      for (const report of reports) await send(server, key, report)
      const sessions = reports.reduce((n, r) => n + r.sessions.length, 0)
      console.log(`Round ${round}: ${sessions} sessions from ${reports.length} reporters`)
    } catch (error) {
      // A server that is away for a while, or has had too many calls, is tried again.
      if (round === 1 || !(error instanceof Stop) || error.code !== 1) throw error
      console.log(error.message)
    }
    if (once) return
    await new Promise(done => setTimeout(done, every * 1000))
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    if (!(error instanceof Stop)) throw error
    console.error(error.message)
    process.exitCode = error.code
  })
}
