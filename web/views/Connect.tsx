// How a machine comes to report here.
import type { ReactNode } from 'react'

const GUIDE = 'https://github.com/ihudak/shipwright/blob/main/plugins/workflows-core/docs/commands/watchbill.md'

// The command is not there before Claude Code has set it up. children: the second step, in a terminal.
// team: whether this server is one for a team.
export const Steps = ({ team, children }: { team: boolean; children: ReactNode }) => (
  <>
    <ol className="steps">
      <li>In Claude Code, type <code>/workflows-core:watchbill</code>. It sets up the command <b>watchbill</b>.</li>
      <li>{children}</li>
    </ol>
    <p>
      {/* In a tab of its own: what is shown here can be shown only once. */}
      <a href={GUIDE} target="_blank" rel="noreferrer">The guide</a> says what you see then.
      {team && ' A team sees sessions only on projects that name this server.'}
    </p>
  </>
)
