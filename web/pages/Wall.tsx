// The wall in the view that its person chose, and the panel of one session over it.
import { type ComponentType, useCallback, useEffect, useState } from 'react'
import type { List, View } from '../../server/people.ts'
import { useWall } from '../api.ts'
import { earlyOf, sizesOf } from '../model/context.ts'
import { serverTime } from '../model/time.ts'
import { Link } from '../router.tsx'
import { Away } from '../views/Away.tsx'
import { ByProject } from '../views/ByProject.tsx'
import { Steps } from '../views/Connect.tsx'
import { EarlyCount, EarlySaid, UnsizedCount, useTitle } from '../views/Early.tsx'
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
const WITH_LIST: View[] = ['grid', 'needs-me']

// wish: below which size Claude should not compact. keep: opens a view or a list, which stays for the next visit.
type PageProps = {
  view: View; list: List; team: boolean; wish: number | null; keep: (changes: { view?: View; list?: List }) => void
}

export function WallPage({ view, list, team, wish, keep }: PageProps) {
  const { wall, ahead, offline, signedOut, reload } = useWall()
  const now = useNow(ahead)
  const [opened, setOpened] = useState<string>()
  const [sought, setSought] = useState<ViewProps['sought']>()
  const found = useCallback(() => setSought(undefined), [])
  const early = earlyOf(wall?.sessions ?? [], wish)
  useTitle(early.size, signedOut)
  if (!wall) return offline && <Away />

  const Chosen = VIEWS[view]
  const session = wall.sessions.find(s => keyOf(s) === opened)
  // Its session has left the wall: the panel must not open by itself when it comes back.
  if (opened !== undefined && !session) setOpened(undefined)
  const own = wall.sessions.some(s => s.mine)
  const told = wall.sessions.some(s => s.mine && s.details)
  const { unsized, later } = sizesOf(wall.sessions, now)
  const props: ViewProps = {
    wall, now, early, unsized, list, ...(sought && { sought }), found, open: s => setOpened(keyOf(s)), choose: list => keep({ list }),
  }
  // To the first of these in the list by context, and where there is no list, to a view that has one.
  const lead = (to: ViewProps['sought']) => () => {
    keep({ list: 'context', ...(!WITH_LIST.includes(view) && { view: 'grid' }) })
    setSought(to)
  }
  const warning = <EarlyCount n={early.size} lead={lead('early')} />
  const quiet = <UnsizedCount n={unsized.size} wanted={wish !== null && !early.size} lead={lead('unsized')} />
  return (
    <>
      {!own && <Connect again={wall.machines.length > 0} team={team} />}
      {(own || wall.machines.length > 0 || view === 'team') && (
        // Each card has room for a foot as soon as one of them has something to say there.
        <div className={[offline && 'past', wall.sessions.some(hasFoot) && 'footed'].filter(Boolean).join(' ')}>
          <EarlySaid n={early.size} />
          {OWN.includes(view)
            ? <Subscriptions wall={wall} now={now} quiet={quiet} warning={warning}>{dims => <Chosen {...props} dims={dims} />}</Subscriptions>
            : <>{told && <div className="subhead">{quiet}{warning}</div>}<Chosen {...props} /></>}
        </div>
      )}
      {session && (
        <SessionPanel key={opened} wall={wall} now={now} s={session} early={early.get(session)}
          unsized={unsized.has(session)} later={later.has(session)} wish={wish} reload={reload} close={() => setOpened(undefined)} />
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
