// The list "Go here next": which of one's own sessions to turn to.
import type { ShownState, WallSession } from '../../server/wall.ts'
import { byTime } from './time.ts'

// The states that wait for their person, the most pressing first.
const WAITING: ShownState[] = ['needs-you', 'stopped', 'done']

// The longest wait first within each state.
export function goHereNext(sessions: WallSession[]): WallSession[] {
  return sessions.filter(s => s.mine && WAITING.includes(s.state)).sort((a, b) =>
    WAITING.indexOf(a.state) - WAITING.indexOf(b.state) || byTime(a.since, b.since) || a.id.localeCompare(b.id))
}
