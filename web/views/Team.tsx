// What everybody in a project sees of each other, and where two people are on one Epic.
import { clashes } from '../model/clash.ts'
import { teamProjects } from '../model/project.ts'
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
        a session waits or stopped, titles that Claude made up, folders, limits, costs, accounts, machine load, and your
        other projects are shown to you alone.
      </p>
      {!projects.length && <p>No session of a project runs now.</p>}
      {projects.map(({ id, name, sessions }) => (
        <section key={id} className="proj" aria-label={name}>
          <div className="ph">
            <h2>{name}</h2>
            <span className="slot">
              {many(sessions.length, 'session')},{' '}
              {many(new Set(sessions.map(s => s.person.id)).size, 'person', 'people')}
            </span>
          </div>
          {all.filter(c => c.project === id).map(({ epic, people }) => (
            <p key={epic} className="clash">
              <Sign sign="!" color="needs-you">
                <span>
                  {`${NUMBERS[people.length] ?? people.length} people on ${epic}: `}
                  {listed(people.map(one => `${one.name} (${one.command})`))}
                </span>
              </Sign>
            </p>
          ))}
          <div className="grid">{sessions.map(s => <TeamTile key={keyOf(s)} s={s} {...p} />)}</div>
        </section>
      ))}
    </>
  )
}
