// One's own sessions under their projects, and to which servers each project is reported.
import type { ShownState, WallSession } from '../../server/wall.ts'
import { ownProjects } from '../model/project.ts'
import { keyOf, PlacedTile, type ViewProps } from './SessionTile.tsx'
import { Sign, signOf } from './State.tsx'
import { listed, many } from './words.ts'

const hostOf = (server: string): string => URL.canParse(server) ? new URL(server).host : server

export function ByProject(p: ViewProps) {
  return ownProjects(p.wall).map(({ id, name, servers, sessions }) => (
    <section key={id ?? ''} className="proj" aria-label={name}>
      <div className="ph">
        <h2>{name}</h2>
        <span className="slot">{many(sessions.length, 'session')}</span>
        <Count sessions={sessions} state="needs-you" words={n => many(n, 'needs you', 'need you')} />
        <Count sessions={sessions} state="stopped" words={n => `${n} stopped`} />
        <Count sessions={sessions} state="done" words={n => `${n} done`} />
        {servers && <span className="chip">reports to: {listed(servers.map(hostOf))}</span>}
      </div>
      <div className="grid">{sessions.map(s => <PlacedTile key={keyOf(s)} s={s} {...p} />)}</div>
    </section>
  ))
}

type CountProps = { sessions: WallSession[]; state: ShownState; words: (n: number) => string }
function Count({ sessions, state, words }: CountProps) {
  const n = sessions.filter(s => s.state === state).length
  return n > 0 && <Sign sign={signOf(state)} color={state}><span>{words(n)}</span></Sign>
}
