// The wall in the view that its person chose, and the panel of one session over it.
import { type ComponentType, useEffect, useState } from 'react'
import type { List, View } from '../../server/people.ts'
import { useWall } from '../api.ts'
import { serverTime } from '../model/time.ts'
import { Link } from '../router.tsx'
import { Away } from '../views/Away.tsx'
import { ByProject } from '../views/ByProject.tsx'
import { Steps } from '../views/Connect.tsx'
import { GridAndList } from '../views/GridAndList.tsx'
import { NeedsMe } from '../views/NeedsMe.tsx'
import { Paper } from '../views/Paper.tsx'
import { SessionPanel } from '../views/SessionPanel.tsx'
import { hasFoot, keyOf, type ViewProps } from '../views/SessionTile.tsx'
import { Subscriptions } from '../views/Subscriptions.tsx'
import { Team } from '../views/Team.tsx'

const VIEWS: Record<View, ComponentType<ViewProps>> = {
  grid: GridAndList, paper: Paper, 'needs-me': NeedsMe, project: ByProject, team: Team,
}

// The views of the wall itself, which is one's own.
const OWN: View[] = ['grid', 'paper', 'needs-me']

type PageProps = { view: View; team: boolean; list: List; choose: (list: List) => void }

export function WallPage({ view, team, ...lists }: PageProps) {
  const { wall, ahead, offline, reload } = useWall()
  const now = useNow(ahead)
  const [opened, setOpened] = useState<string>()
  if (!wall) return offline && <Away />

  const Chosen = VIEWS[view]
  const session = wall.sessions.find(s => keyOf(s) === opened)
  // Its session has left the wall: the panel must not open by itself when it comes back.
  if (opened !== undefined && !session) setOpened(undefined)
  const own = wall.sessions.some(s => s.mine)
  const props: ViewProps = { wall, now, open: s => setOpened(keyOf(s)), ...lists }
  return (
    <>
      {!own && <Connect again={wall.machines.length > 0} team={team} />}
      {(own || wall.machines.length > 0 || view === 'team') && (
        // Each card has room for a foot as soon as one of them has something to say there.
        <div className={[offline && 'past', wall.sessions.some(hasFoot) && 'footed'].filter(Boolean).join(' ')}>
          {OWN.includes(view)
            ? <Subscriptions wall={wall} now={now}>{dims => <Chosen {...props} dims={dims} />}</Subscriptions>
            : <Chosen {...props} />}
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
const Connect = ({ again, team }: { again: boolean; team: boolean }) => (
  <section className="proj connect" aria-label="Connect a machine">
    <h2>{again ? 'None of your sessions runs now' : 'Connect your first machine'}</h2>
    <p>
      {again ? 'To connect another machine:'
        : 'Your Claude Code sessions show up here once their machine is connected.'}
    </p>
    <Steps team={team}>
      In a terminal, not in Claude, run <code>watchbill connect {location.origin}</code>. It asks for a key, which you
      make under <Link to="/keys">Keys</Link>.
    </Steps>
  </section>
)
