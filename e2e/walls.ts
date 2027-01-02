// The walls that the layout is looked at with, as reports. All names are made up.
import { randomUUID } from 'node:crypto'
import type { Details, Report, ReportedSession } from '../contract/report.ts'
import { createSimulation } from '../tools/simulate.ts'

const GB = 2 ** 30
const MINUTE = 60_000

// screens: how many sessions stand on each desktop of each screen. loose: how many have no place.
type Desk = { name: string; screens?: number[][]; loose?: number }

// What a session does, by its number: everything that can change while it stays where it is.
type Doing = Pick<ReportedSession, 'state' | 'summary' | 'reason' | 'epic' | 'command' | 'details'>
export type Look = (i: number, now: number) => Doing

const at = (now: number, minutes: number) => new Date(now - minutes * MINUTE).toISOString()

// Whose each session is, by its number, and stays.
const ACCOUNTS: Details[] = [
  { accountId: '1f6b0c9d2e7a4583', account: 'Ana', plan: 'Max' },
  { accountId: '8a40e7135bd2c69f', organization: 'Orchard Ltd', plan: 'Team' },
  { accountId: 'c2d95e8f01b6a734', organization: 'The Bookstore and its Reading Rooms Ltd', plan: 'Enterprise' },
]
const limitsOf = (i: number, now: number, percent: number): Details => ({
  limitsAt: at(now, 1),
  limits: i % 3 === 2
    ? [{ name: 'usage', window: 'month', percent, spent: percent * 100, budget: 10_000 }]
    : ([['5h'], ['7d'], ['7d', 'Opus'], ['7d', 'Sonnet']] as const).map(([window, model], n) => ({
      name: window, window, ...(model && { model }), percent: Math.max(0, percent - n), // Today, in some days, and in seven: "Sat 9 Jan, 02:13" is the longest that it can say.
      resetsAt: at(now, [-200, -5000, -10_000, -10_000][n]!),
    })),
})

export const usual: Look = (i, now) => ({
  state: (['working', 'done', 'needs-you', 'working', 'stopped', 'done'] as const)[i % 6]!,
  summary: ['Export of reading lists', 'Onboarding screens, group 3', 'Gift cards', ''][i % 4]!,
  ...(i % 6 === 2 && { reason: 'Asks which of two interfaces to keep' }),
  ...(i % 6 === 4 && { reason: 'Usage limit' }),
  ...(i % 5 && { epic: { key: `LAMP-${i % 7 + 1}-0${i % 9 + 1}` },
    command: { name: ['design', 'implement', 'conformance'][i % 3]!, works: true, startedAt: at(now, 50) } }),
  details: { contextPercent: 7 * i % 100, model: 'Opus 5.6', effort: 'high', ...limitsOf(i, now, 30 + i % 3 * 25) },
})
// The least that a card can say, and the most. One session alone says how full its context is, so that all
// cards have room for it from the start.
export const quiet: Look = i => ({ state: 'done', summary: '', ...(i === 0 && { details: { contextPercent: 1 } }) })
// The same of a session that belongs to a project.
export const quietInProject: Look = (i, now) => ({ ...quiet(i, now), epic: { key: 'LAMP-1' } })
export const loud: Look = (i, now) => ({
  ...(i % 2
    ? { state: 'stopped', reason: 'Usage limit' }
    : { state: 'needs-you', reason: 'Asks which of the two interfaces for reading lists it is to keep, and why' }),
  summary: 'Export of reading lists with all their books, in the order of the shelf',
  epic: { key: 'LAMP-010-02-13', title: 'Export' },
  command: { name: 'promote-decisions', works: true, startedAt: at(now, 50) },
  details: {
    repo: 'bookstore-warehouse-api', contextPercent: 100, model: 'Opus 5.6 with a long context', effort: 'medium',
    ...limitsOf(i, now, 100),
  },
})

// Limits that have started again, of the whole and of one model, and a full one with a date. And money beside a plan.
export const freed: Look = (i, now) => ({
  ...quiet(i, now), details: {
    contextPercent: 1, limitsAt: at(now, 1), limits: i % 3 === 2 ? [
      { name: '5h', window: '5h', percent: 1, resetsAt: at(now, -60) },
      { name: 'spend', window: 'month', percent: 20, spent: 1042.42, budget: 5000, currency: 'EUR', resetsAt: at(now, -5000) },
    ] : ([['5h', -30], ['7d', -1000], ['7d', -1000, 'Opus'], ['7d', 10_000, 'Sonnet']] as const)
      .map(([window, ends, model]) => ({ name: window, window, ...(model && { model }), percent: 100, resetsAt: at(now, -ends) })),
  },
})

// The same, where each keeps to its repository: a new one gets a button in the head of a project. Some are done,
// so that the head counts all three.
export const loudInPlace: Look = (i, now) => {
  const { details: { repo: _, ...details } = {}, ...does } = loud(i, now)
  const { reason: _why, ...done } = does
  return i % 3 === 2 ? { ...done, state: 'done', details } : { ...does, details }
}

// Every third session on the first account, on the second, and on one that changes: what is told of it. Of a
// fourth nothing is known but that it runs.
export const NOBODY: Details = { accountId: undefined, account: undefined, organization: undefined, plan: undefined }
export const accountsAre = (third: (now: number) => Details, all = false): Look => (i, now) => ({
  ...quiet(i, now),
  details: {
    contextPercent: 1, ...limitsOf(0, now, 50),
    ...(all || i % 3 === 2 ? { limits: undefined, limitsAt: undefined, ...NOBODY, ...third(now) } : ACCOUNTS[i % 3]),
  },
})
// Two limits that end in so many minutes, or ended before.
export const ending = (now: number, minutes: number): Details => ({
  limitsAt: at(now, 1), limits: (['5h', '7d'] as const).map(window => ({ name: window, window, percent: 100, resetsAt: at(now, -minutes) })),
})
export const ORCHARD = ACCOUNTS[1]!

const LAMP = { id: '7d2f8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b01', name: 'Lantern and Bookshop', key: 'wbp_example-lantern' }
const FULL = { cpu: 100, memory: 97, disk: 50 }

// What is reported, each time by the same reporters. Without a look it is as at the start. busy: the machines
// are as full as can be.
type Next = (now: number, look?: Look, busy?: boolean) => Report[]

// The wall of a real desk, as the simulator has it. Its sessions stay, whatever they are made to do.
function simulated(): Next {
  const first = createSimulation({ wall: 'screens', names: 'all', scope: 'everything', seed: 1 }).next(Date.now())
  let seq = 0
  return (now, look, busy) => {
    let i = 0
    seq++
    return first.map((report) => {
      const sessions = !look ? report.sessions
        : report.sessions.map(({ id, kind, since, startedAt, repo, place, details }): ReportedSession => {
          const n = i++
          const does = look(n, now)
          return {
            id, kind, since, startedAt, repo, ...(place && { place }), ...(does.epic && { project: LAMP.id }), ...does,
            details: { folder: details!.folder, ...ACCOUNTS[n % 3], ...does.details },
          }
        })
      const machine = report.machine!
      return {
        ...report, sessions, reporter: { ...report.reporter, seq }, ...(look && { projects: [LAMP] }),
        machine: { ...machine, load: { ...machine.load!, ...(busy && FULL) } },
      }
    })
  }
}

// One reporter for each machine.
function wallOf(desks: Desk[]): Next {
  const ids = desks.map(() => randomUUID())
  let seq = 0
  return (now, look = usual, busy = false) => {
    let i = 0
    seq++
    return desks.map(({ name, screens = [], loose = 0 }, n) => {
      const places = screens.flatMap((desktops, s) => desktops.flatMap((count, d) =>
        Array.from({ length: count }, (_, p) => ({ screen: s + 1, desktop: d + 1, order: `P${p + 1}` }))))
      return {
        v: 1, reporter: { id: ids[n]!, seq, version: '0.1.0', scope: 'everything' },
        machine: {
          name, os: 'Debian 13', arch: 'x86_64', cores: 16, memoryBytes: 125 * GB, diskBytes: 1843 * GB,
          load: {
            ...(busy ? FULL : { cpu: 9 + n * 30, memory: 22 + n * 24, disk: 12 + n * 28 }),
            seenFrom: 'host', sessionsMemoryBytes: 8 * GB,
          },
        },
        projects: [LAMP], ended: [],
        sessions: [...places, ...Array.from({ length: loose }, () => undefined)].map((place) => {
          const does = look(i, now)
          return {
            id: `session-${i}`, kind: 'interactive', since: at(now, 7 + i++ * 11), startedAt: at(now, 5000 - i),
            repo: 'lantern-firmware', ...(does.epic && { project: LAMP.id }), ...does, ...(place && { place }),
            details: { folder: `/workspace/lantern-firmware${i % 3 ? `-${i % 9}` : ''}`, ...ACCOUNTS[(i - 1) % 3], ...does.details },
          }
        }),
      }
    })
  }
}

const EVERY_DESKTOP = [[3, 3, 3, 3], [3, 3, 3, 3]]

export const WALLS = {
  one: () => wallOf([{ name: 'workstation', screens: [[1]] }]),
  screens: simulated,
  four: () => wallOf(['homeserver', 'macbook', 'mini', 'workstation'].map(name => ({ name, screens: EVERY_DESKTOP }))),
  // And a desktop that is free, two sessions without a place, and a machine without any.
  five: () => wallOf([{ name: 'macbook', loose: 2 }, { name: 'mini' }, { name: 'workstation', screens: [[5, 0, 2]], loose: 1 }]),
  // One machine with a single session beside one with eight desktops, and one that uses the last of a screen.
  eight: () => wallOf([
    { name: 'macbook', screens: [[1]] }, { name: 'mini', screens: [[], [0, 1]] },
    { name: 'workstation', screens: [[1, 1, 2, 1, 1, 1, 0, 1], [2, 2]] },
  ]),
  // Small ones, for which there is room again where the list, or the load, has gone out of the way.
  pair: () => wallOf([{ name: 'workstation', screens: [[2], [1]] }]),
  uneven: () => wallOf([{ name: 'workstation', screens: [[3, 1]] }]),
  // Five sessions beside each other take a whole number of pixels, so that they can fit to the pixel.
  exact: () => wallOf([{ name: 'workstation', screens: [[3, 2], [1]] }]),
}
export type WallName = keyof typeof WALLS
