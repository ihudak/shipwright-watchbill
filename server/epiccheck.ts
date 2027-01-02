// The Epic check: who else runs a command on the Epic that somebody starts on. A command waits two
// seconds for the answer. Who may see a session is decided in access.ts, and when it is silent in
// wall.ts.
import type { EpicCheck, EpicCheckAnswer } from '../contract/report.ts'
import { maySeeEach } from './access.ts'
import { type Db, tx } from './db.ts'
import { HttpError } from './errors.ts'
import { clean } from './intake.ts'
import { dropPrivate, resolveProject, standsAs } from './projects.ts'
import { silence } from './wall.ts'

type Other = EpicCheckAnswer['others'][number]

const MOST_OTHERS = 20 // as the contract has it
const KINDS = ['running', 'open', 'silent'] // the order of the answer

type Row = {
  person: string; project: string; name: string; command: string; started_at: string; ended_at: string | null
  machine: string | null; last_seen: number; bye: number | null
}

// Takes a check that checkFault has let through. It changes what a report would change of the person
// and the project, which they join if they may, and nothing else.
export function whoElse(db: Db, person: string, check: EpicCheck, now: number, startedAt: number): EpicCheckAnswer {
  const project = { ...check.project, name: clean(check.project.name) }
  if (!project.name.trim()) throw new HttpError(400, 'project.name is empty', 'project.name')
  const status = tx(db, () => {
    const status = resolveProject(db, person, project, now)
    dropPrivate(db, person) // so that asking leaves no row of a private project behind
    return status
  })

  // The asking session is this person's one with that id: another person can have the same.
  const rows = db.prepare(`SELECT s.person, s.project, p.name, s.body_json ->> '$.command.name' AS command,
      s.body_json ->> '$.command.startedAt' AS started_at, s.body_json ->> '$.command.endedAt' AS ended_at,
      r.machine, r.last_seen, r.bye
    FROM session s JOIN person p ON p.id = s.person
      JOIN reporter r ON r.person = s.person AND r.id = s.reporter
    WHERE s.project = :project AND s.crashed IS NULL AND s.dismissed IS NULL
      AND NOT (s.person = :person AND s.id = :session)
      AND s.body_json ->> '$.command.works' = 1
      AND lower(s.body_json ->> '$.epic.key') = lower(:key)
    ORDER BY s.person, s.id`)
    .all({ project: standsAs(db, person, project.id), person, session: check.sessionId, key: check.key }) as Row[]
  const sights = maySeeEach(db, person, rows)
  const isSilent = silence(db, now, startedAt)

  const others = rows.flatMap((row, i): Other[] => {
    if (sights[i] === 'none') return []
    const mine = sights[i] === 'all'
    const kind = isSilent(row) ? 'silent' : row.ended_at !== null ? 'open' : 'running'
    return [{
      person: row.name,
      you: mine,
      command: row.command,
      kind,
      since: kind === 'open' ? row.ended_at! : row.started_at,
      lastSeen: new Date(row.last_seen).toISOString(),
      ...(mine && row.machine !== null && { machine: row.machine }),
    }]
  })
  others.sort((a, b) =>
    KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || Date.parse(b.since) - Date.parse(a.since))
  return { status, others: others.slice(0, MOST_OTHERS) }
}
