// The wall in the view that its person chose, and the panel of one session over it.
import { type ComponentType, useEffect, useState } from 'react'
import type { View } from '../../server/people.ts'
import { useWall } from '../api.ts'
import { serverTime } from '../model/time.ts'
import { Link } from '../router.tsx'
import { Away } from '../views/Away.tsx'
import { ByProject } from '../views/ByProject.tsx'
import { GridAndList } from '../views/GridAndList.tsx'
import { NeedsMe } from '../views/NeedsMe.tsx'
import { Paper } from '../views/Paper.tsx'
import { SessionPanel } from '../views/SessionPanel.tsx'
import { keyOf, type ViewProps } from '../views/SessionTile.tsx'
import { Team } from '../views/Team.tsx'

const VIEWS: Record<View, ComponentType<ViewProps>> = {
  grid: GridAndList, paper: Paper, 'needs-me': NeedsMe, project: ByProject, team: Team,
}

export function WallPage({ view }: { view: View }) {
  const { wall, ahead, offline, reload } = useWall()
  const now = useNow(ahead)
  const [opened, setOpened] = useState<string>()
  if (!wall) return offline && <Away />

  const Chosen = VIEWS[view]
  const session = wall.sessions.find(s => keyOf(s) === opened)
  // Its session has left the wall: the panel must not open by itself when it comes back.
  if (opened !== undefined && !session) setOpened(undefined)
  const own = wall.sessions.some(s => s.mine)
  return (
    <>
      {!own && <Connect again={wall.machines.length > 0} />}
      {(own || wall.machines.length > 0 || view === 'team') && (
        <div className={offline ? 'past' : undefined}>
          <Chosen wall={wall} now={now} open={s => setOpened(keyOf(s))} />
        </div>
      )}
      {session && (
        <SessionPanel key={opened} wall={wall} now={now} s={session} reload={reload}
          close={() => setOpened(undefined)} />
      )}
      {offline && <Away since={wall.now} now={now} />}
    </>
  )
}

// The server's time at this moment. The texts follow every 30 seconds, and as soon as a hidden page
// is shown.
function useNow(ahead: number): string {
  const [, setCount] = useState(0)
  useEffect(() => {
    const tick = () => setCount(n => n + 1)
    const timer = setInterval(tick, 30_000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  return serverTime(ahead, Date.now())
}

// again: this person has connected a machine already.
const Connect = ({ again }: { again: boolean }) => (
  <section className="proj connect" aria-label="Connect a machine">
    <h2>{again ? 'None of your sessions runs now' : 'Connect your first machine'}</h2>
    <p>
      {again ? 'To connect another machine:'
        : 'Your Claude Code sessions show up here once their machine is connected.'}
    </p>
    <p><code>watchbill connect {location.origin}</code></p>
    <p>Run this in a terminal, not in Claude. It asks for a key, which you make under <Link to="/keys">Keys</Link>.</p>
  </section>
)
