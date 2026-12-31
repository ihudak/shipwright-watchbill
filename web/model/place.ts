// Where one's own sessions stand: machines as rows, their desktops as columns. What a session does
// never changes its place, so that nothing jumps.
import type { WallMachine, WallSession } from '../../server/wall.ts'
import { byTime } from './time.ts'

type Column = { screen: number; desktop: number; width: number } // width: in sessions, to share the room
type Row = { machine: WallMachine; desktops: WallSession[][]; loose: WallSession[] } // loose: not placed

const NARROWEST = 1.1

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
    return {
      machine,
      desktops: columns.map(c => here
        .filter(s => s.place?.screen === c.screen && s.place.desktop === c.desktop).sort(byName)),
      loose: here.filter(s => !s.place).sort(byStart),
    }
  })
  return {
    columns: columns.map((c, i) => ({ ...c, width: Math.max(NARROWEST, ...rows.map(r => r.desktops[i]!.length)) })),
    rows,
  }
}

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
