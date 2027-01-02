// A project with its sessions: in the head, between what the view says there, the repositories in which
// they work. A pressed one dims the cards of the others, and moves none. Nothing of it is stored.
import { type ReactNode, useState } from 'react'
import type { WallSession } from '../../server/wall.ts'
import { repoOf } from '../model/project.ts'

const names = new Intl.Collator('en', { sensitivity: 'base' })

type Props = {
  name: string
  sessions: WallSession[]
  head: ReactNode
  tail?: ReactNode // behind the repositories
  notes?: ReactNode // between the head and the cards
  card: (s: WallSession, dim: boolean) => ReactNode
}

export function ProjectSection({ name, sessions, head, tail, notes, card }: Props) {
  const [picked, setPicked] = useState<string>()
  const counts = new Map<string, number>()
  for (const repo of sessions.map(repoOf))
    if (repo !== undefined) counts.set(repo, (counts.get(repo) ?? 0) + 1)
  // One repository alone has nothing to be told apart from.
  const repos = counts.size < 2 ? [] : [...counts].sort(([a], [b]) => names.compare(a, b))
  // One that has no button any more lets go, or cards would stay dimmed with nothing to press.
  if (picked !== undefined && !repos.some(([repo]) => repo === picked)) setPicked(undefined)
  return (
    <section className="proj" aria-label={name}>
      <div className="ph">
        <h2>{name}</h2>
        {head}
        {repos.length > 0 && (
          <span className="repos" role="group" aria-label="Repositories">
            {repos.map(([repo, n]) => (
              <button key={repo} type="button" className="chip" aria-pressed={repo === picked}
                onClick={() => setPicked(repo === picked ? undefined : repo)}>
                <bdi dir="auto">{repo}</bdi> {n}
              </button>
            ))}
          </span>
        )}
        {tail}
      </div>
      {notes}
      <div className="grid">{sessions.map(s => card(s, picked !== undefined && repoOf(s) !== picked))}</div>
    </section>
  )
}
