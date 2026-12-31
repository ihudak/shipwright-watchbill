// The frame around the pages, and which page stands in it.
import type { View } from '../server/people.ts'
import type { ShownState } from '../server/wall.ts'
import { call, type Me, useMe } from './api.ts'
import { WallPage } from './pages/Wall.tsx'
import { go, Link, usePath } from './router.tsx'
import { Away } from './views/Away.tsx'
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
  if (isAlone(path)) return <main tabIndex={-1}><NotYet /></main>
  return <Framed path={path} />
}

function Framed({ path }: { path: string }) {
  const { me, offline, set } = useMe()
  if (!me) return <main tabIndex={-1}>{offline && <Away />}</main>

  function choose(view: View) {
    go('/')
    if (view === me!.view) return
    set({ ...me!, view })
    // Where this fails, the view is open all the same. Only the next visit does not know of it.
    call('PUT', '/me', { view }).catch(() => {})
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
                onClick={() => choose(view)}>
                {name}
              </button>
            ))}
          </div>
          <ul className="key" aria-label="Signs">
            {SIGNS.map(state => <li key={state}><StateMeaning state={state} /></li>)}
          </ul>
        </div>
      </header>
      <main tabIndex={-1}><Page path={path} me={me} /></main>
    </>
  )
}

function Page({ path, me }: { path: string; me: Me }) {
  if (path === '/') return <WallPage view={me.view} />
  if (path === '/people' || path === '/keys' || path === '/projects' || path === '/profile') return <NotYet />
  return <p>There is no such page.</p>
}

const NotYet = () => <p>This page is not there yet.</p>
