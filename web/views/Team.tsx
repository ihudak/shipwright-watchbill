// What everybody in a project sees of each other, and where two people are on one Epic.
import { clashes } from '../model/clash.ts'
import { teamProjects } from '../model/project.ts'
import { ProjectSection } from './ProjectSection.tsx'
import { keyOf, TeamTile, type ViewProps } from './SessionTile.tsx'
import { Sign } from './State.tsx'
import { listed, many } from './words.ts'

const NUMBERS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six']

export function Team(p: ViewProps) {
  const projects = teamProjects(p.wall)
  const all = clashes(p.wall.sessions)
  return (
    <>
      <p className="note">
        What everybody in the team sees: who, which Epic, which command, which repository, the summary, and the state. Why
        a session waits or stopped, titles that Claude made up, limits, costs, accounts, how full the context is, machine
        load, and your other projects are shown to you alone, and others never see the path of your folder. Your own cards
        show where you work now.
      </p>
      {!projects.length && <p>No session of a project runs now.</p>}
      {projects.map(({ id, name, sessions }) => (
        <ProjectSection key={id} name={name} sessions={sessions}
          head={(
            <span className="slot">
              {many(sessions.length, 'session')},{' '}
              {many(new Set(sessions.map(s => s.person.id)).size, 'person', 'people')}
            </span>
          )}
          notes={all.filter(c => c.project === id).map(({ epic, people }) => (
            <p key={epic} className="clash">
              <Sign sign="!" color="needs-you">
                <span>
                  {`${NUMBERS[people.length] ?? people.length} people on ${epic}: `}
                  {listed(people.map(one => `${one.name} (${one.command})`))}
                </span>
              </Sign>
            </p>
          ))}
          card={(s, dim) => <TeamTile key={keyOf(s)} s={s} dim={dim} {...p} />} />
      ))}
    </>
  )
}
