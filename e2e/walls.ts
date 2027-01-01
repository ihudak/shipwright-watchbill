// The walls that the layout is looked at with, as reports. All names are made up.
import { randomUUID } from 'node:crypto'
import type { Report, ReportedSession } from '../contract/report.ts'
import { createSimulation } from '../tools/simulate.ts'

const GB = 2 ** 30
const MINUTE = 60_000

// screens: how many sessions stand on each desktop of each screen. loose: how many have no place.
type Desk = { name: string; screens?: number[][]; loose?: number }

// What a session does, by its number: everything that can change while it stays where it is.
type Doing = Pick<ReportedSession, 'state' | 'summary' | 'reason' | 'epic' | 'command' | 'details'>
export type Look = (i: number, now: number) => Doing

const at = (now: number, minutes: number) => new Date(now - minutes * MINUTE).toISOString()

export const usual: Look = (i, now) => ({
  state: (['working', 'done', 'needs-you', 'working', 'stopped', 'done'] as const)[i % 6]!,
  summary: ['Export of reading lists', 'Onboarding screens, group 3', 'Gift cards', ''][i % 4]!,
  ...(i % 6 === 2 && { reason: 'Asks which of two interfaces to keep' }),
  ...(i % 6 === 4 && { reason: 'Usage limit' }),
  ...(i % 5 && { epic: { key: `LAMP-${i % 7 + 1}-0${i % 9 + 1}` },
    command: { name: ['design', 'implement', 'conformance'][i % 3]!, works: true, startedAt: at(now, 50) } }),
  details: { contextPercent: 40 + i % 50, plan: 'Personal', limits: [{ name: '5 h', percent: 100, resetsAt: at(now, -200) }] },
})
// The least that a card can say, and the most.
export const quiet: Look = () => ({ state: 'done', summary: '' })
export const loud: Look = (_, now) => ({
  state: 'needs-you', reason: 'Asks which of the two interfaces for reading lists it is to keep, and why',
  summary: 'Export of reading lists with all their books, in the order of the shelf',
  epic: { key: 'LAMP-010-021', title: 'Export' }, command: { name: 'conformance', works: true, startedAt: at(now, 50) },
  details: { repo: 'bookstore-warehouse-api', contextPercent: 88, plan: 'Enterprise' },
})

const LAMP = { id: '7d2f8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b01', name: 'Lantern', key: 'wbp_example-lantern' }

// One reporter for each machine. Call the function again for the next report of the same wall. busy: its
// machines are as full as can be.
function wallOf(desks: Desk[]) {
  const ids = desks.map(() => randomUUID())
  let seq = 0
  return (now: number, look: Look = usual, busy = false): Report[] => {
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
            ...(busy ? { cpu: 100, memory: 97, disk: 50 } : { cpu: 9 + n * 30, memory: 22 + n * 24, disk: 12 + n * 28 }),
            seenFrom: 'host', sessionsMemoryBytes: 8 * GB,
          },
        },
        projects: [LAMP], ended: [],
        sessions: [...places, ...Array.from({ length: loose }, () => undefined)].map((place) => {
          const does = look(i, now)
          return {
            id: `session-${i}`, kind: 'interactive', since: at(now, 7 + i++ * 11), startedAt: at(now, 5000 - i),
            repo: 'lantern-firmware', ...(does.epic && { project: LAMP.id }), ...does, ...(place && { place }),
            details: { folder: `/workspace/lantern-firmware${i % 3 ? `-${i % 9}` : ''}`, ...does.details },
          }
        }),
      }
    })
  }
}

const EVERY_DESKTOP = [[3, 3, 3, 3], [3, 3, 3, 3]]

export const WALLS = {
  one: () => wallOf([{ name: 'workstation', screens: [[1]] }]),
  // The wall of a real desk, as the simulator has it.
  screens: () => {
    const simulation = createSimulation({ wall: 'screens', names: 'all', scope: 'everything', seed: 1 })
    return (now: number, _look?: Look, _busy?: boolean) => simulation.next(now)
  },
  four: () => wallOf(['homeserver', 'macbook', 'mini', 'workstation'].map(name => ({ name, screens: EVERY_DESKTOP }))),
  // And a desktop that is free, two sessions without a place, and a machine without any.
  five: () => wallOf([{ name: 'macbook', loose: 2 }, { name: 'mini' }, { name: 'workstation', screens: [[5, 0, 2]], loose: 1 }]),
}
export type WallName = keyof typeof WALLS
