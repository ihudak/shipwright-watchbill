// Where one's own sessions stand: machines as rows, their desktops as columns. What a session does
// never changes its place, so that nothing jumps.
import type { Place } from '../../contract/report.ts'
import type { WallMachine, WallSession } from '../../server/wall.ts'
import { byTime } from './time.ts'

type Column = { screen: number; desktop: number; width: number } // width: in sessions, to share the room
// screens: those that the machine uses. shown: of each desktop, whether it is one of the machine's own, up
// to the last one that it uses on that screen: what is free before that tells where the others are.
// loose: not placed.
type Row = { machine: WallMachine; screens: number[]; desktops: WallSession[][]; shown: boolean[]; loose: WallSession[] }

const NARROWEST = 1.1

// Two people can have a session of the same id.
export const keyOf = (s: WallSession): string => `${s.person.id} ${s.id}`

// Numbers sort as numbers, and upper and lower case count the same.
const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

const byStart = (a: WallSession, b: WallSession) => byTime(a.startedAt, b.startedAt) || a.id.localeCompare(b.id)
const byName = (a: WallSession, b: WallSession) => natural.compare(a.place!.order, b.place!.order) || byStart(a, b)

export function layOut(machines: WallMachine[], sessions: WallSession[]): { columns: Column[]; rows: Row[] } {
  const known = new Set(machines.map(m => m.id))
  const shown = sessions.filter(s => s.mine && s.machine !== undefined && known.has(s.machine))
  const columns = columnsOf(shown)
  const rows = machines.map((machine) => {
    const here = shown.filter(s => s.machine === machine.id)
    const places = here.flatMap(s => s.place ?? [])
    return {
      machine,
      screens: [...new Set(places.map(p => p.screen))],
      desktops: columns.map(c => here
        .filter(s => s.place?.screen === c.screen && s.place.desktop === c.desktop).sort(byName)),
      shown: columns.map(c => places.some(p => p.screen === c.screen && p.desktop >= c.desktop)),
      loose: here.filter(s => !s.place).sort(byStart),
    }
  })
  return {
    columns: columns.map((c, i) => ({ ...c, width: Math.max(NARROWEST, ...rows.map(r => r.desktops[i]!.length)) })),
    rows,
  }
}

// Between two desktops of a screen stands a break, which is the gap between them while there is room. For
// each, the desktops that have to fit beside each other, or they go below each other there. First the
// screen parts into halves, and then each half: four become two and two, and never three and one.
export const breaksOf = <T>(desktops: T[]): T[][] => desktops.slice(1).map((_, i) => {
  const after = i + 1
  const half = after & -after // the largest power of two that divides it
  return desktops.slice(after - half, after + half)
})

// On each screen in use, every desktop from the first to the last in use.
function columnsOf(sessions: WallSession[]): { screen: number; desktop: number }[] {
  const places = sessions.flatMap(s => s.place ?? [])
  const screens = [...new Set(places.map(p => p.screen))].sort((a, b) => a - b)
  return screens.flatMap((screen) => {
    const used = places.filter(p => p.screen === screen).map(p => p.desktop)
    const first = Math.min(...used)
    return Array.from({ length: Math.max(...used) - first + 1 }, (_, i) => ({ screen, desktop: first + i }))
  })
}

// One's own sessions of which no machine is known: a server that gets only a team's projects is not
// told about machines.
export function withoutMachine(machines: WallMachine[], sessions: WallSession[]): WallSession[] {
  const known = new Set(machines.map(m => m.id))
  return sessions.filter(s => s.mine && (s.machine === undefined || !known.has(s.machine))).sort(byStart)
}

// All one's own sessions one after the other, as the grid is read.
export const inOrder = (machines: WallMachine[], sessions: WallSession[]): WallSession[] => [
  ...layOut(machines, sessions).rows.flatMap(r => [...r.desktops.flat(), ...r.loose]),
  ...withoutMachine(machines, sessions),
]

// The number in a leading P<number>, which is a habit and not a rule.
export function partOf(place: Place): number | undefined {
  const part = /^\s*P([0-9]+)\b/i.exec(place.order)?.[1]
  return part === undefined ? undefined : Number(part)
}

export function placeName(place: Place): string {
  const part = partOf(place)
  return `S${place.screen}D${place.desktop}${part === undefined ? '' : `P${part}`}`
}

export const lastPart = (folder: string): string => folder.split('/').filter(Boolean).at(-1) ?? folder

// A folder with the home folder as ~, on Linux and macOS.
export const shortFolder = (folder: string): string =>
  folder.replace(/^(\/home\/[^/]+|\/Users\/[^/]+|\/root)(?=\/|$)/, '~')
