// Two people at work on the same Epic at the same time.
import type { WallSession } from '../../server/wall.ts'
import { byTime } from './time.ts'

type Clash = { epic: string; project: string; people: { name: string; command: string }[] }
type Working = WallSession & Required<Pick<WallSession, 'project' | 'epic' | 'command'>>

const names = new Intl.Collator('en', { sensitivity: 'base' })

// A command that has not ended, in a session that is still heard of and has not stopped.
const isWorking = (s: WallSession): s is Working =>
  s.project !== undefined && s.epic !== undefined && !!s.command?.works && s.command.endedAt === undefined
  && s.state !== 'no-signal' && s.state !== 'stopped'

export function clashes(sessions: WallSession[]): Clash[] {
  // An Epic key counts the same in any case.
  const byEpic = Map.groupBy(sessions.filter(isWorking), s => JSON.stringify([s.project, s.epic.key.toLowerCase()]))
  return [...byEpic.values()].flatMap((list) => {
    const latest = new Map<string, Working>() // of each person, the command that started last
    for (const s of list) {
      const other = latest.get(s.person.id)
      if (!other || byTime(s.command.startedAt, other.command.startedAt) > 0) latest.set(s.person.id, s)
    }
    if (latest.size < 2) return []
    const people = [...latest.values()]
      .sort((a, b) => Number(b.mine) - Number(a.mine) || names.compare(a.person.name, b.person.name))
      .map(s => ({ name: s.mine ? 'you' : s.person.name, command: s.command.name }))
    return [{ epic: list[0]!.epic.key, project: list[0]!.project, people }]
  })
}
