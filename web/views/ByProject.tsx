// One's own sessions under their projects, and to which servers each project is reported.
import type { ShownState, WallSession } from '../../server/wall.ts'
import { ownProjects } from '../model/project.ts'
import { ProjectSection } from './ProjectSection.tsx'
import { keyOf, PlacedTile, type ViewProps } from './SessionTile.tsx'
import { Sign, signOf } from './State.tsx'
import { listed, many } from './words.ts'

const hostOf = (server: string): string => URL.canParse(server) ? new URL(server).host : server

export function ByProject(p: ViewProps) {
  return ownProjects(p.wall).map(({ id, name, servers, sessions }) => (
    <ProjectSection key={id ?? ''} name={name} sessions={sessions}
      head={(
        <>
          <span className="slot">{many(sessions.length, 'session')}</span>
          {servers && <span className="chip">reports to: {listed(servers.map(hostOf))}</span>}
        </>
      )}
      tail={(
        <span className="counts">
          <Count sessions={sessions} state="needs-you" words={n => many(n, 'needs you', 'need you')} />
          <Count sessions={sessions} state="stopped" words={n => `${n} stopped`} />
          <Count sessions={sessions} state="done" words={n => `${n} done`} />
        </span>
      )}
      card={(s, dim) => <PlacedTile key={keyOf(s)} s={s} dim={dim} {...p} />} />
  ))
}

type CountProps = { sessions: WallSession[]; state: ShownState; words: (n: number) => string }
function Count({ sessions, state, words }: CountProps) {
  const n = sessions.filter(s => s.state === state).length
  return n > 0 && <Sign sign={signOf(state)} color={state}><span>{words(n)}</span></Sign>
}
