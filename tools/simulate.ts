// Stands in for the reporters, which do not exist yet: the 25 sessions on 4 machines of
// docs/superpowers/specs/mockups/live-views.html, changing as time goes by. It is a client like any
// other: HTTP with an API key, and every report one that the contract allows.
//   npm run simulate -- --server <url> --key <key>     (the key also from WATCHBILL_KEY)
//     [--names all|some|none] [--scope everything|work] [--every <seconds>] [--seed <n>] [--once]
import { randomInt, randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import { level } from '../contract/load.ts'
import { isAllowed, type ProjectRef, type Report, type ReportedSession, type State } from '../contract/report.ts'

export type Settings = { names: 'all' | 'some' | 'none'; scope: 'everything' | 'work'; seed: number }

// Made up, as is everything here: the ids and keys only look random.
const HOME = 'https://home.example.com'
const TEAM = 'https://watch.example.com'
const PROJECTS = {
  Lantern: { id: '7d2f8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b01', name: 'Lantern', key: 'wbp_example-lantern', servers: [HOME] },
  Orchard: { id: '3f2b8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b10', name: 'Orchard', key: 'wbp_example-orchard', servers: [TEAM, HOME] },
  Bookstore: { id: '9a1c5e7d-2b4f-4c8a-8e3d-6f0b2a9d1c52', name: 'Bookstore', key: 'wbp_example-bookstore', servers: [TEAM, HOME] },
} satisfies Record<string, ProjectRef>
type ProjectName = keyof typeof PROJECTS

const GB = 2 ** 30
// The repository in which the sessions of a project work. A session of no project has the last part of
// its folder in its place.
const REPOS: Record<ProjectName, string[]> = {
  Lantern: ['lantern-firmware'], Orchard: ['orchard-app'], Bookstore: ['bookstore-api', 'bookstore-web'],
}
const LOOSE = ['notes', 'dotfiles', 'scripts']
// One that was started in one repository and makes its changes in another.
const ELSEWHERE = { i: 13, folder: 'bookstore-api' }
// sessions: the memory in GB that they take together.
const MACHINES = [
  { name: 'workstation', os: 'openSUSE Tumbleweed', arch: 'x86_64', cores: 24, gb: 64, cpu: 58, memory: 71, disk: 62, sessions: 8 },
  { name: 'macbook', os: 'macOS 15.4', arch: 'arm64', cores: 12, gb: 36, cpu: 91, memory: 94, disk: 81, sessions: 9 },
  { name: 'mini', os: 'macOS 15.4', arch: 'arm64', cores: 10, gb: 24, cpu: 74, memory: 83, disk: 55, sessions: 8 },
  { name: 'homeserver', os: 'Debian 13', arch: 'x86_64', cores: 16, gb: 64, cpu: 22, memory: 38, disk: 84, sessions: 5 },
]

// The container beside workstation. It reports once and is heard of no more, as one that was cut off:
// so its card has two reporters, and its session turns grey after two minutes, as in the mockup.
const CONTAINER = { name: 'notes-48213', version: '0.11.0', mode: 'restricted', cpus: 4, memoryBytes: 8 * GB }
const IN_CONTAINER = 8

// machine, desktop, part, state, project, Epic, command, summary, minutes in that state, context %, plan,
// and why it waits or stopped. The summaries stand for what a person types as the session's name.
type Row = [number, number, number, State, ProjectName | '', string, string, string, number, number, string, string?]
const ROWS: Row[] = [
  [0, 1, 1, 'needs-you', 'Lantern', 'LAMP-4-05', 'design', 'Export of reading lists', 12, 61, 'Personal', 'Asks which of two interfaces to keep'],
  [0, 1, 2, 'working', 'Lantern', 'LAMP-6-03', 'implement', 'Writing the tests for group 2', 4, 38, 'Personal'],
  [0, 1, 3, 'working', 'Lantern', 'LAMP-6-01', 'conformance', 'Tracing requirement 14 of 22', 9, 44, 'Personal'],
  [0, 2, 1, 'done', '', '', '', 'Superpowers brainstorming', 31, 52, 'Personal'],
  [0, 2, 2, 'working', '', '', '', 'Dotfiles clean-up', 2, 27, 'Personal'],
  [0, 3, 1, 'working', 'Orchard', 'ORCH-010-02', 'implement', 'Onboarding screens, group 3', 15, 70, 'Team'],
  [0, 3, 2, 'needs-you', 'Orchard', 'ORCH-020-01', 'specify', 'Reminders by e-mail', 3, 35, 'Team', 'Wants permission to run a command'],
  [0, 3, 3, 'done', 'Orchard', 'ORCH-021-04', 'design', 'Design pushed, pull request open', 48, 66, 'Team'],
  [0, 4, 1, 'working', '', '', '', 'Notes clean-up', 120, 12, 'Personal'],
  [1, 1, 1, 'working', 'Orchard', 'ORCH-010-03', 'fix', 'Failing login test', 6, 49, 'Team'],
  [1, 1, 2, 'working', 'Orchard', 'ORCH-022-01', 'implement', 'Building the session list', 22, 73, 'Team'],
  [1, 1, 3, 'stopped', 'Orchard', 'ORCH-020-03', 'design', 'Quiet hours', 37, 58, 'Team', 'Usage limit until 21:00'],
  [1, 2, 1, 'working', 'Orchard', 'ORCH-021-01', 'scan', 'Security scan, 3 of 9 parts', 18, 41, 'Team'],
  [1, 2, 2, 'working', 'Bookstore', 'BOOK-1-02', 'implement', 'Back-in-stock e-mail', 7, 33, 'Enterprise'],
  [1, 3, 1, 'done', 'Bookstore', 'BOOK-1-01', 'conformance', 'Passed, 18 of 18', 65, 47, 'Enterprise'],
  [2, 1, 1, 'working', 'Bookstore', 'BOOK-2-01', 'epics', 'Drafting Epic 4 of 7', 5, 29, 'Enterprise'],
  [2, 1, 2, 'needs-you', 'Bookstore', 'BOOK-2', 'create-ard', 'Gift cards', 26, 55, 'Enterprise', 'Asks to accept a risk'],
  [2, 2, 1, 'working', 'Lantern', 'LAMP-3-02', 'specify', 'Reading the parent PRD', 1, 18, 'Personal'],
  [2, 2, 2, 'working', 'Lantern', 'LAMP-3-04', 'design', 'Threat review', 11, 63, 'Personal'],
  [2, 2, 3, 'done', 'Lantern', 'LAMP-3-01', 'implement', 'All tests pass, pull request open', 15, 71, 'Personal'],
  [2, 3, 1, 'working', '', '', '', 'Trying a new terminal theme', 3, 9, 'Personal'],
  [3, 1, 1, 'working', 'Orchard', 'ORCH-010-05', 'implement', 'API for reminders', 13, 46, 'Team'],
  [3, 1, 2, 'working', 'Orchard', 'ORCH-010-06', 'implement', 'Database migration', 8, 51, 'Team'],
  [3, 2, 1, 'done', '', '', '', 'Weekly report script', 20, 22, 'Personal'],
  [3, 2, 2, 'working', 'Lantern', 'LAMP-1-01', 'specify', 'Second review round', 10, 57, 'Personal'],
]

// What comes after a command that is done, and what the next one says while it works.
const NEXT: Record<string, string> = {
  'create-ard': 'epics', epics: 'specify', specify: 'design', design: 'implement', implement: 'conformance',
  conformance: 'specify', fix: 'implement', scan: 'fix',
}
const WORKING: Record<string, string> = {
  'create-ard': 'Weighing the options', scan: 'Security scan, 1 of 9 parts',
  epics: 'Drafting Epic 1 of 6', specify: 'Reading the parent PRD', design: 'Comparing two interfaces',
  implement: 'Writing the tests for group 1', conformance: 'Tracing requirement 1 of 22', fix: 'Looking for the cause',
}
// Sessions without a command.
const CHORES = ['Superpowers brainstorming', 'Dotfiles clean-up', 'Weekly report script', 'Trying a new terminal theme']
const DONE: Record<string, string> = {
  specify: 'Specification pushed, pull request open', design: 'Design pushed, pull request open',
  implement: 'All tests pass, pull request open', conformance: 'Passed, 18 of 18',
}

// The states that wait for their person. most: as many as the mockup has. least: so many stay.
// comes and goes: the chance in a round that one begins to wait, or goes on working. why: the reasons;
// what is done needs none.
const WAITING = [
  { state: 'needs-you', most: 3, least: 1, comes: 0.12, goes: 0.07, why: [
    'Asks which of two interfaces to keep', 'Wants permission to run a command', 'Asks to accept a risk', 'Waits for an answer',
  ] },
  { state: 'done', most: 5, least: 2, comes: 0.1, goes: 0.05, why: [] },
  { state: 'stopped', most: 1, least: 0, comes: 0.02, goes: 0.03, why: ['Usage limit until 21:00', 'Error from the API'] },
] as const

const MINUTE = 60_000
const ENDS_REPEATED = 10 * MINUTE
const iso = (time: number) => new Date(time).toISOString()

type Slot = {
  i: number; machine: number; desktop: number; part: number; plan: string
  project: ProjectName | ''; epic: string; command: string
  state: State; summary: string; reason?: string; since: number; started: number; commandStarted: number
  context: number; tokensIn: number; tokensOut: number; cost: number; linesAdded: number; linesRemoved: number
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
export function createSimulation({ names, scope, seed }: Settings) {
  const rng = random(seed)
  const chance = (p: number) => rng() < p
  const pick = <T>(all: readonly T[]): T => all[Math.floor(rng() * all.length)]!
  const reporters = MACHINES.map(() => randomUUID())
  const containerReporter = randomUUID()
  const loads = MACHINES.map(({ cpu, memory, disk }) => ({ cpu, memory, disk }))
  let slots: Slot[] = []
  let begun = 0
  let round = 0

  const begin = (now: number): Slot[] => ROWS.map((row, i) => {
    const [machine, desktop, part, state, project, epic, command, summary, minutes, context, plan, reason] = row
    return {
      i, machine, desktop, part, plan, project, epic, command, state, summary, reason,
      since: now - minutes * MINUTE, started: now - (300 - i * 3) * MINUTE,
      commandStarted: now - (minutes + 35) * MINUTE,
      context, tokensIn: context * 10_000, tokensOut: (10 + i) * 1000, cost: 1.7 + i * 1.13,
      linesAdded: 40 + i * 17, linesRemoved: 6 + i * 3,
    }
  })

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
      const base = MACHINES[i]!
      for (const kind of ['cpu', 'memory', 'disk'] as const) {
        const value = load[kind] + Math.floor(rng() * 3) - 1
        // Near the mockup's value, and in its color. Memory moves less, or the verdict would change.
        const near = Math.abs(value - base[kind]) <= (kind === 'cpu' ? 5 : 2)
        if (near && level(kind, value) === level(kind, base[kind])) load[kind] = value
      }
    }

    for (const slot of slots) {
      if (slot.away && slot.away.back <= round) {
        // After a crash the session is taken up again. After closing, a new one starts in its place.
        if (slot.away.how === 'closed') {
          Object.assign(slot, { started: now, commandStarted: now, context: 8, tokensIn: 80_000, tokensOut: 2000,
            cost: 0.2, linesAdded: 0, linesRemoved: 0, summary: working(slot) })
          setState(slot, 'working', now)
        }
        delete slot.away
      }
      if (slot.away || slot.state !== 'working' || !chance(0.15)) continue
      progress(slot)
      slot.context = slot.context >= 90 ? 20 : slot.context + 1 // full: Claude compacts
      slot.tokensIn += 9000
      slot.tokensOut += 700
      slot.cost += 0.11
      slot.linesAdded += 7
      slot.linesRemoved += 2
    }

    const here = slots.filter(s => !s.away && s.i !== IN_CONTAINER)
    for (const { state, most, least, comes, goes, why } of WAITING) {
      const waiting = here.filter(s => s.state === state)
      if (waiting.length > least && chance(goes)) goOn(pick(waiting), now)
      else if (waiting.length < most && chance(comes)) {
        const slot = pick(here.filter(s => s.state === 'working'))
        if (state === 'done') slot.summary = DONE[slot.command] ?? slot.summary
        setState(slot, state, now, pick<string>(why))
      }
    }

    const away = slots.filter(s => s.away)
    if (away.length < 2 && chance(0.02)) {
      const slot = pick(here.filter(s => s.state === 'working'))
      const how = chance(0.3) && !away.some(s => s.away!.how === 'crashed') ? 'crashed' : 'closed'
      slot.away = { how, at: now, back: round + 12 + Math.floor(rng() * 24) }
    }
  }

  const placed = ({ machine, desktop, i }: Slot): boolean => names === 'all'
    || (names === 'some' && (machine === 0 ? i !== 4 && i !== IN_CONTAINER : machine === 1 && desktop === 1))

  function session(slot: Slot, now: number): ReportedSession {
    const { i, state, reason, project, epic, command, plan } = slot
    const work = scope === 'work'
    // Where nobody named the session, the text is the title that Claude made up, and no summary.
    const named = placed(slot)
    const order = `P${slot.part} ${slot.summary}`
    const repos = project ? REPOS[project] : LOOSE
    const repo = repos[i % repos.length]!
    const folder = i === ELSEWHERE.i ? ELSEWHERE.folder : repo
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
      ...(!work && named && { place: { screen: 1, desktop: slot.desktop, order } }),
      ...(!work && {
        details: {
          folder: `/home/you/dev/${folder}`,
          repo,
          ...(epic && { addedFolders: ['/home/you/dev/specs'], branch: `${command}/${epic}` }),
          linesAdded: slot.linesAdded, linesRemoved: slot.linesRemoved,
          uncommittedAdded: i * 4, uncommittedRemoved: i,
          contextPercent: slot.context, contextWindow: 1_000_000,
          tokensIn: slot.tokensIn, tokensOut: slot.tokensOut, costUsd: slot.cost,
          model: 'Opus 5.6', effort: 'high', thinking: true, plan,
          limits: [
            { name: '5 h', percent: 42, resetsAt: iso(begun + 116 * MINUTE) },
            { name: '7 d', percent: 63, resetsAt: iso(begun + 3 * 24 * 60 * MINUTE) },
          ],
          claudeVersion: '2.1.358', shipwrightVersion: '1.212.1', runningMs: now - slot.started,
          ...(named ? { name: `S1D${slot.desktop}${order}` } : { title: slot.summary }),
        },
      }),
    }
  }

  function report(id: string, machine: number, own: Slot[], now: number, container?: typeof CONTAINER): Report {
    const told = scope === 'work' ? own.filter(s => s.project === 'Orchard' || s.project === 'Bookstore') : own
    const sessions = told.filter(s => !s.away).map(s => session(s, now))
    const ended = told.flatMap(s => s.away && now - s.away.at < ENDS_REPEATED
      ? [{ id: idOf(s.i), how: s.away.how, at: iso(s.away.at) }] : [])
    const used = new Set(told.map(s => s.project))
    const { name, os, arch, cores, gb, sessions: memory } = MACHINES[machine]!
    return {
      v: 1,
      reporter: { id, seq: round, version: '0.1.0', scope },
      ...(scope === 'everything' && {
        machine: {
          name, os, arch, cores, memoryBytes: gb * GB,
          load: { ...loads[machine]!, seenFrom: 'host' as const, sessionsMemoryBytes: (container ? 0.5 : memory) * GB },
          ...(container && { container }),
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
      const own = (machine: number) => slots.filter(s => s.machine === machine && s.i !== IN_CONTAINER)
      // The container first, so that the load of the machine's own reporter is the newest.
      return [
        ...(round === 1 && scope === 'everything'
          ? [report(containerReporter, 0, [slots[IN_CONTAINER]!], now, CONTAINER)] : []),
        ...reporters.map((id, machine) => report(id, machine, own(machine), now)),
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
      server: { type: 'string' }, key: { type: 'string' }, names: { type: 'string', default: 'all' },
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
  const { server, names, scope, once } = values
  const key = values.key ?? env.WATCHBILL_KEY?.trim()
  const every = Number(values.every)
  const seed = values.seed === undefined ? randomInt(2 ** 31) : Number(values.seed)
  if (!server) throw new Stop('The server is missing: give --server <address>')
  if (!['http:', 'https:'].includes(URL.parse(server)?.protocol ?? ''))
    throw new Stop('--server has to be an http or https address')
  if (!key) throw new Stop('The key is missing: give --key or set WATCHBILL_KEY')
  // Anything else could not be sent in a header.
  if (!/^[!-~]+$/.test(key)) throw new Stop('The server refused the key')
  if (names !== 'all' && names !== 'some' && names !== 'none') throw new Stop('--names has to be all, some or none')
  if (scope !== 'everything' && scope !== 'work') throw new Stop('--scope has to be everything or work')
  // Shorter shows nothing more and counts against the key's limit. Longer, and sessions turn grey between rounds.
  if (!(every >= 3 && every <= 60)) throw new Stop('--every has to be from 3 to 60 seconds')
  if (!Number.isSafeInteger(seed)) throw new Stop('--seed has to be a whole number')
  return { server: new URL(server), key, names, scope, every, seed, once } as const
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
