// How full a machine is. The pages and the server use the same thresholds.
import type { Load } from './report.ts'

type Kind = 'cpu' | 'memory' | 'disk'
type Level = 'good' | 'warn' | 'crit'
type Verdict = { level: Level | 'unknown'; text: string }

export function level(kind: Kind, percent: number): Level {
  const [warn, crit] = kind === 'disk' ? [80, 95] : [75, 90]
  return percent >= crit ? 'crit' : percent >= warn ? 'warn' : 'good'
}

// The level of a verdict follows CPU and memory. A disk that fills up is added to the text.
// sessions: those whose memory load.sessionsMemoryBytes is.
export function verdict({ load, memoryBytes, sessions }: { load?: Load; memoryBytes: number; sessions: number }): Verdict {
  if (!load) return { level: 'unknown', text: 'Load not known' }
  const room = roomFor(load, memoryBytes, sessions)
  if (level('disk', load.disk) !== 'good') room.text += ', disk filling up'
  return room
}

function roomFor(load: Load, memoryBytes: number, sessions: number): Verdict & { level: Level } {
  const levels = [level('cpu', load.cpu), level('memory', load.memory)]
  if (levels.includes('crit')) return { level: 'crit', text: 'Overloaded: move something' }
  const full = { level: 'warn', text: 'Full: add nothing' } as const
  if (levels.includes('warn')) return { ...full }

  // How many sessions of the present average size fit below the warning threshold of memory.
  const used = (load.memory / 100) * memoryBytes
  const perSession = (load.sessionsMemoryBytes ?? 0) / sessions
  const more = Math.floor((0.75 * memoryBytes - used) / perSession)
  // With no session or no memory named for them there is no average to count with.
  if (!(perSession > 0 && Number.isFinite(perSession)) || more > 5) return { level: 'good', text: 'Room for more' }
  return more < 1 ? { ...full } : { level: 'good', text: `Room for ${more} more` }
}
