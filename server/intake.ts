// Puts a report into the tables: what a reporter says is the present state of all its sessions.
import type { Report, ReportAnswer } from '../contract/report.ts'
import { type Db, tx } from './db.ts'
import { HttpError } from './errors.ts'
import { textOrNull, UNSHOWN } from './people.ts'
import { dropPrivate, resolveProject, standsAs, statusIn } from './projects.ts'
import { KNOWS_MACHINE, silentSince } from './wall.ts'

// Text from a reporter as it is stored: on one line, without control characters, and not too long.
export const clean = (text: string, max = 200): string =>
  Array.from(text.toWellFormed().replace(/[\t\n\r]+/g, ' ').replace(UNSHOWN, '')).slice(0, max).join('')

// The fields that are no text to be shown: ids, keys and times. They stay as they are, and the
// contract lets no id or key hold what would have to be cleaned.
const AS_THEY_ARE = new Set(['id', 'was', 'project', 'key', 'since', 'startedAt', 'endedAt', 'resetsAt', 'limitsAt', 'at'])
// An address that is cut leads somewhere else. The contract limits these to 300.
const ADDRESSES = new Set(['address', 'servers'])

// Every text of the report, however deep. A field that the contract gets later is cleaned too.
export function cleaned<T>(value: T, field = ''): T {
  if (typeof value === 'string')
    return (AS_THEY_ARE.has(field) ? value : clean(value, ADDRESSES.has(field) ? 300 : 200)) as T
  if (Array.isArray(value)) return value.map(item => cleaned(item, field)) as T
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, cleaned(item, name)])) as T
}

type Field = [path: string, value: string | undefined]

// The contract's pattern for a time lets impossible dates through.
function checkTimes({ sessions, ended }: Report): void {
  const times: Field[] = [
    ...sessions.flatMap((s, i): Field[] => [
      [`sessions[${i}].since`, s.since],
      [`sessions[${i}].startedAt`, s.startedAt],
      [`sessions[${i}].command.startedAt`, s.command?.startedAt],
      [`sessions[${i}].command.endedAt`, s.command?.endedAt],
      [`sessions[${i}].details.limitsAt`, s.details?.limitsAt],
      ...(s.details?.limits ?? []).map((l, n): Field => [`sessions[${i}].details.limits[${n}].resetsAt`, l.resetsAt]),
    ]),
    ...ended.map((e, i): Field => [`ended[${i}].at`, e.at]),
  ]
  const wrong = times.find(([, time]) => time !== undefined && Number.isNaN(Date.parse(time)))
  if (wrong) throw new HttpError(400, `${wrong[0]} is a time that does not exist`, wrong[0])
}

// A name of which nothing is left cannot be shown.
function checkNames({ machine, projects, sessions }: Report): void {
  const names: Field[] = [
    ['machine.name', machine?.name],
    ['machine.container.name', machine?.container?.name],
    ...projects.map((p, i): Field => [`projects[${i}].name`, p.name]),
  ]
  // Of these two, which are read at a glance, one of invisible characters alone is none either.
  const short: Field[] = sessions.flatMap((s, i): Field[] => [
    [`sessions[${i}].command.name`, s.command?.name],
    [`sessions[${i}].repo`, s.repo],
    [`sessions[${i}].details.repo`, s.details?.repo],
  ])
  const unseen = /[\s\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu
  const empty = names.find(([, name]) => name?.trim() === '')
    ?? short.find(([, name]) => name?.replace(unseen, '') === '')
  if (empty) throw new HttpError(400, `${empty[0]} is empty`, empty[0])
}

// Of the ends that one report holds for a session, the latest is what happened last. At the same
// time the crash counts.
function lastEnds(ended: Report['ended']): Report['ended'] {
  const last = new Map<string, Report['ended'][number]>()
  for (const end of ended) {
    const other = last.get(end.id)
    const later = other ? Date.parse(end.at) - Date.parse(other.at) : 1
    if (later > 0 || (later === 0 && end.how === 'crashed')) last.set(end.id, end)
  }
  return [...last.values()]
}

const MOST_SESSIONS = 1000 // of one person
const MOST_IDLE_REPORTERS = 100 // of one person, without sessions

// A reporter that is new may be one of many that came and went: those without sessions are cut to the
// ones heard from last. One that knows what its machine is stays, as in the sweep.
function cutReporters(db: Db, person: string, now: number): void {
  db.prepare(`DELETE FROM reporter WHERE person = :person AND id IN (
      SELECT id FROM reporter r WHERE person = :person AND NOT ${KNOWS_MACHINE} AND NOT EXISTS
        (SELECT 1 FROM session s WHERE s.person = r.person AND s.reporter = r.id)
      ORDER BY last_seen DESC, rowid DESC LIMIT -1 OFFSET :most)`)
    .run({ person, most: MOST_IDLE_REPORTERS, grey: silentSince(db, now) })
}

// The machine as the reporter's row holds it, with loadAt: when the report came that brought the load.
// A team gets to know nothing about it, and a goodbye that says nothing about the machine or its load
// leaves what was known.
function machineJson({ reporter, machine }: Report, before: string | null, now: number): string | null {
  if (reporter.scope === 'work') return null
  if (reporter.bye && !machine) return before
  if (!machine) return null
  if (machine.load) return JSON.stringify({ ...machine, loadAt: now })
  const { load, loadAt } = reporter.bye && before !== null ? JSON.parse(before) : {}
  return JSON.stringify({ ...machine, load, loadAt })
}

function store(db: Db, person: string, report: Report, before: string | null, now: number): void {
  const { id, seq, scope, bye } = report.reporter
  const json = machineJson(report, before, now)
  db.prepare(`INSERT INTO reporter (id, person, seq, machine, machine_json, last_seen, bye)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (person, id) DO UPDATE SET seq = excluded.seq, machine = excluded.machine,
      machine_json = excluded.machine_json, last_seen = excluded.last_seen, bye = excluded.bye`)
    .run(id, person, seq, json === null ? null : JSON.parse(json).name as string, json, now, bye ? now : null)

  const sessions = bye ? [] : report.sessions
  const listed = new Set(sessions.map(s => s.id))

  // An end counts only for a session that this reporter still has. One that is in the list too is
  // running again: an end is repeated for a while. Who is not known here gets no row.
  const close = db.prepare('DELETE FROM session WHERE person = ? AND reporter = ? AND id = ?')
  const crash = db.prepare(`UPDATE session SET state = 'stopped', reason = 'ended unexpectedly', since = ?, crashed = ?
    WHERE person = ? AND reporter = ? AND id = ? AND crashed IS NULL`)
  for (const end of lastEnds(report.ended)) {
    if (listed.has(end.id)) continue
    if (end.how === 'closed') close.run(person, id, end.id)
    else crash.run(Date.parse(end.at), now, person, id, end.id)
  }

  const put = db.prepare(`INSERT INTO session (id, person, reporter, project, repo, state, reason, since, started, body_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (person, id) DO UPDATE SET reporter = excluded.reporter, project = excluded.project,
      repo = excluded.repo, state = excluded.state, reason = excluded.reason, since = excluded.since,
      started = excluded.started, body_json = excluded.body_json, crashed = NULL, dismissed = NULL`)
  for (const { id: session, project, repo, state, reason, since, startedAt, ...rest } of sessions) {
    put.run(session, person, id, project ?? null, repo ?? null, state, reason ?? null,
      Date.parse(since), Date.parse(startedAt), JSON.stringify(rest))
  }

  db.prepare(`DELETE FROM session WHERE person = ? AND reporter = ? AND crashed IS NULL
    AND id NOT IN (SELECT value FROM json_each(?))`).run(person, id, JSON.stringify([...listed]))

  // What is left from before, such as a crashed session, loses what a team may not know. One that is
  // of no project, or of a private one, goes as a whole.
  if (scope === 'work') {
    db.prepare(`DELETE FROM session WHERE person = ? AND reporter = ?
      AND (project IS NULL OR project LIKE 'addr:%')`).run(person, id)
    db.prepare(`UPDATE session SET body_json = json_remove(body_json, '$.place', '$.details')
      WHERE person = ? AND reporter = ?`).run(person, id)
  }
}

// Takes in a report that reportFault has let through, all of it or nothing. One that is not newer than
// the last of its reporter changes nothing.
export function applyReport(db: Db, person: string, report: Report, now: number): ReportAnswer {
  checkTimes(report)
  const clear = cleaned(report)
  checkNames(clear)
  return tx(db, (): ReportAnswer => {
    const before = db.prepare('SELECT seq, machine_json FROM reporter WHERE person = ? AND id = ?')
      .get(person, clear.reporter.id)
    if (before && clear.reporter.seq <= (before.seq as number)) return { ok: true, stale: true, projects: [] }

    const gitName = textOrNull(clear.gitName ?? null)
    if (gitName) db.prepare('UPDATE person SET git_name = ? WHERE id = ? AND git_name IS NULL').run(gitName, person)

    for (const ref of clear.projects) resolveProject(db, person, ref, now)
    // Asked once all are known: one of them can say what an address in the same list has become. The
    // answer is about the ids that the reporter knows.
    const standing = new Map(clear.projects.map(({ id }) => [id, standsAs(db, person, id)]))
    const projects = clear.projects.map(({ id }) => ({ id, status: statusIn(db, person, standing.get(id)!) }))
    const sessions = clear.sessions.map(s => s.project === undefined ? s
      : { ...s, project: standing.get(s.project) ?? s.project })
    store(db, person, { ...clear, sessions }, (before?.machine_json ?? null) as string | null, now)
    dropPrivate(db, person)
    const { n } = db.prepare('SELECT count(*) AS n FROM session WHERE person = ?').get(person)!
    if (Number(n) > MOST_SESSIONS) throw new HttpError(400, `There are more than ${MOST_SESSIONS} sessions`)
    if (!before) cutReporters(db, person, now)
    return { ok: true, projects }
  })
}
