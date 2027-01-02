// The frame around the pages, and which page stands in it.
import { useEffect } from 'react'
import type { List, View } from '../server/people.ts'
import type { ShownState } from '../server/wall.ts'
import { askStart, call, type Me, useAnswer, useLive, useMe } from './api.ts'
import { Invitation } from './pages/Invitation.tsx'
import { Keys } from './pages/Keys.tsx'
import { People } from './pages/People.tsx'
import { Profile } from './pages/Profile.tsx'
import { Projects } from './pages/Projects.tsx'
import { Setup } from './pages/Setup.tsx'
import { SignIn } from './pages/SignIn.tsx'
import { WallPage } from './pages/Wall.tsx'
import { go, Link, usePath } from './router.tsx'
import { Away } from './views/Away.tsx'
import { Boundary } from './views/Boundary.tsx'
import { StateMeaning } from './views/State.tsx'

const VIEWS: [View, string][] = [
  ['grid', 'Grid and list'], ['paper', 'Paper drawing'], ['needs-me', 'Who needs me first'],
  ['project', 'By project'], ['team', 'Team'],
]
const SIGNS: ShownState[] = ['needs-you', 'stopped', 'done', 'working', 'no-signal']

// For those who are not signed in yet.
const isAlone = (path: string) => /^\/(setup|signin|invitation\/[^/]+)$/.test(path)

export function App() {
  const path = usePath()
  return <Boundary>{isAlone(path) ? <Alone path={path} /> : <Framed path={path} />}</Boundary>
}

// An empty server opens Setup whatever the path: nobody can be signed in there, so every other page
// leads to signing in, and that leads here.
function Alone({ path }: { path: string }) {
  const { data: start, offline } = useAnswer(askStart)
  const inPlace = start && start.setup === (path === '/setup')
  useEffect(() => {
    if (start && !inPlace) go(start.setup ? '/setup' : '/', { replace: true })
  }, [start, inPlace])
  return (
    <main className="alone" tabIndex={-1}>
      <h1>Watchbill</h1>
      {inPlace && (
        start.setup ? <Setup /> : path === '/signin' ? <SignIn start={start} />
          : <Invitation key={path} token={path.split('/')[2]!} start={start} />
      )}
      {offline && <Away />}
    </main>
  )
}

function Framed({ path }: { path: string }) {
  const { data: me, offline, set } = useMe()
  if (!me) return <main tabIndex={-1}>{offline && <Away />}</main>

  function keep(changes: { view?: View; list?: List }) {
    const { view = me!.view, list = me!.list } = changes
    if (view === me!.view && list === me!.list) return
    set({ ...me!, view, list })
    // Where this fails, it is open all the same. Only the next visit does not know of it.
    call('PUT', '/me', changes).catch(() => {})
  }
  return (
    <>
      <header>
        <div className="head">
          <h1><Link to="/">Watchbill</Link></h1>
          <nav aria-label="Pages">
            {me.admin && <Link to="/people">People</Link>}
            <Link to="/keys">Keys</Link>
            <Link to="/projects">Projects</Link>
            <Link to="/profile">Profile</Link>
          </nav>
        </div>
        <div className="bar">
          <div className="seg" role="group" aria-label="View">
            {VIEWS.map(([view, name]) => (
              <button key={view} type="button" aria-pressed={path === '/' && me.view === view}
                onClick={() => { go('/'); keep({ view }) }}>
                {name}
              </button>
            ))}
          </div>
          <ul className="key" aria-label="Signs">
            {SIGNS.map(state => <li key={state}><StateMeaning state={state} /></li>)}
          </ul>
        </div>
      </header>
      <main tabIndex={-1}><Page path={path} me={me} set={set} keep={keep} /></main>
    </>
  )
}

type PageProps = { path: string; me: Me; set: (me: Me) => void; keep: (changes: { view?: View; list?: List }) => void }

function Page({ path, me, set, keep }: PageProps) {
  if (path === '/') return <WallPage view={me.view} list={me.list} team={me.team} wish={me.compactBelow} keep={keep} />
  if (path === '/people' && me.admin) return <People me={me} set={set} />
  if (path === '/keys') return <Keys team={me.team} />
  if (path === '/projects') return <Projects me={me} />
  if (path === '/profile') return <Profile me={me} set={set} />
  return <NoPage />
}

// It listens like the others: the frame follows what a page hears, and this can become a page.
const nothing = async () => null
function NoPage() {
  useLive(nothing)
  return <p>There is no such page.</p>
}
