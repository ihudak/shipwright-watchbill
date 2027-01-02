// What a person sees at this moment, and how long it stays there. Who may see a session is decided in
// access.ts. Here is decided how a silent or crashed one is shown.
import { createHash } from 'node:crypto'
import type { Command, Details, Epic, Load, Place, State } from '../contract/report.ts'
import { verdict } from '../contract/load.ts'
import { maySeeEach } from './access.ts'
import { DAY, type Db, keepSetting, setting, tx } from './db.ts'
import { HttpError } from './errors.ts'
import { greyDays, shortenLinks } from './people.ts'
import { dropPrivate, listProjects } from './projects.ts'
import { shortenSignIns } from './signin.ts'

// The pages import these types, and nothing else of this file.
export type ShownState = State | 'no-signal'

// With the limits of its own, where it has some.
type Container = { name: string; version?: string; mode?: string; cpus?: number; memoryBytes?: number }

type Sizes = { cores: number; memoryBytes: number; diskBytes?: number }

export type WallMachine = {
  id: string
  name: string
  os: string
  arch: string
  cores: number
  memoryBytes: number
  load?: Load
  loadAt?: string
  loadOf?: Sizes // what the percentages of the load are a part of, as the same reporter said it
  verdict: { level: string; text: string }
  signal: 'live' | 'silent' | 'no-sessions'
  lastSeen: string
}

export type WallSession = {
  id: string
  person: { id: string; name: string; picture?: string }
  mine: boolean
  state: ShownState
  kind?: 'interactive' | 'background' // only when mine, as are reason, machine, container, place and details
  reason?: string
  since: string
  startedAt: string
  lastSeen: string
  summary: string
  project?: string // the id of one in the wall's projects
  repo?: string // whoever sees the session sees it
  epic?: Epic
  command?: Command
  machine?: string // the id of one in the wall's machines
  container?: Container
  place?: Place
  details?: Details
  canDismiss: boolean
}

export type Wall = {
  now: string
  machines: WallMachine[]
  sessions: WallSession[]
  projects: { id: string; name: string; servers?: string[] }[] // servers: the viewer's own
}

const SILENT_AFTER = 120_000
const CRASHED_STAYS = DAY

const iso = (time: number) => new Date(time).toISOString()

// Notes in 'alive' when the server was last at work. One that has not listened for two minutes yet
// knows nothing of who is silent, and leaves what an earlier run noted.
export function noteAlive(db: Db, startedAt: number, now: number): void {
  if (now - startedAt >= SILENT_AFTER) keepSetting(db, 'alive', now)
}

// For the start of the server, and for its clock being set back, which counts as a start. Keeps when the
// server was last at work before, since this run overwrites it. What it noted by a clock that was ahead
// is brought back to now: else a dead session would go on working until the clock has caught up, and a
// crashed one, a sign-in and a link would last too long.
export function noteStart(db: Db, now: number): void {
  tx(db, () => {
    const alive = setting(db, 'alive')
    if (alive !== undefined) keepSetting(db, 'aliveBefore', Number(alive))
    if (Number(alive) > now) keepSetting(db, 'alive', now)
    db.prepare('UPDATE reporter SET last_seen = ?1 WHERE last_seen > ?1').run(now)
    db.prepare('UPDATE session SET crashed = ?1 WHERE crashed > ?1').run(now)
    shortenSignIns(db, now)
    shortenLinks(db, now)
  })
}

// Says whether nothing is known of a reporter: it said no goodbye, and no word for two minutes. A
// server that has just started has not listened that long yet, so it gives everybody two minutes from
// its start, but not who was silent already when the run before was last at work.
export function silence(db: Db, now: number, startedAt: number) {
  const before = Number(setting(db, 'aliveBefore')) // NaN at a first start: nobody was silent before it
  return (r: { last_seen: number; bye: number | null }): boolean => {
    if (r.bye !== null) return false
    const wasSilent = before - r.last_seen > SILENT_AFTER
    return now - (wasSilent ? r.last_seen : Math.max(r.last_seen, startedAt)) > SILENT_AFTER
  }
}
type IsSilent = ReturnType<typeof silence>

type SessionRow = {
  id: string; person: string; project: string | null; repo: string | null; state: State; reason: string | null
  since: number; started: number; crashed: number | null; body_json: string
  name: string; picture: string | null; machine: string | null; machine_json: string | null
  last_seen: number; bye: number | null
}
type ReporterRow = { machine: string; machine_json: string; last_seen: number; bye: number | null }
type Body = {
  kind: 'interactive' | 'background'; summary: string
  epic?: Epic; command?: Command; place?: Place; details?: Details
}
type MachineBody = Sizes & {
  name: string; os: string; arch: string; load?: Load; loadAt?: number; container?: Container
}

const sizesOf = ({ cores, memoryBytes, diskBytes }: Sizes): Sizes =>
  ({ cores, memoryBytes, ...(diskBytes !== undefined && { diskBytes }) })

// The same for a person and a name in any case, and says nothing of either.
const machineId = (person: string, name: string) =>
  createHash('sha256').update(`${person}\n${name.toLowerCase()}`).digest('hex').slice(0, 32)

// One card for the reporters of one machine, which come newest first. sessions: how many run on the
// live ones that say how much memory their sessions take.
function card(id: string, reporters: ReporterRow[], sessions: number, isSilent: IsSilent): WallMachine {
  const all = reporters.map(r => ({
    ...r, body: JSON.parse(r.machine_json) as MachineBody,
    live: r.bye === null && !isSilent(r),
  }))
  const live = all.filter(r => r.live)
  const onMachine = (r: typeof all[number]) => !r.body.container && r.body.load?.seenFrom !== 'vm'
  const newest = all[0]!
  // What the machine is, one on the machine itself knows, also when it is gone: a container names its
  // own system.
  const values = (all.find(onMachine) ?? newest).body
  // The load is that of the machine itself while it is heard, else of the one heard last. Old values of a
  // reporter that is gone say less than those of one that runs.
  const loaded = (live.some(r => r.body.load) ? live : all).filter(r => r.body.load)
  const from = loaded.find(r => r.live && onMachine(r)) ?? loaded[0]

  let load: Load | undefined
  if (from) {
    const { sessionsMemoryBytes: _, ...rest } = from.body.load!
    const memory = live.flatMap(r => r.body.load?.sessionsMemoryBytes ?? [])
    load = { ...rest, ...(memory.length && { sessionsMemoryBytes: memory.reduce((a, b) => a + b) }) }
  }
  const signal = live.length ? 'live' : all.some(r => r.bye === null) ? 'silent' : 'no-sessions'
  return {
    id, name: values.name, os: values.os, arch: values.arch, cores: values.cores, memoryBytes: values.memoryBytes,
    ...(load && { load, loadAt: iso(from!.body.loadAt!), loadOf: sizesOf(from!.body) }),
    // A machine that is not live promises nothing, and the load of a reporter that is gone says nothing
    // of a live one. The memory is that of the reporter whose load it is.
    verdict: signal === 'live'
      ? verdict({ load: from?.live ? load : undefined, memoryBytes: (from ?? newest).body.memoryBytes, sessions })
      : { level: 'unknown', text: signal === 'silent' ? 'No signal' : 'No sessions' },
    signal,
    lastSeen: iso(newest.last_seen),
  }
}

// startedAt: when the server started.
export function readWall(db: Db, viewer: string, now: number, startedAt: number): Wall {
  const rows = db.prepare(`SELECT s.id, s.person, s.project, s.repo, s.state, s.reason, s.since, s.started, s.crashed,
      s.body_json, p.name, p.picture, r.machine, r.machine_json, r.last_seen, r.bye
    FROM session s JOIN person p ON p.id = s.person
      JOIN reporter r ON r.person = s.person AND r.id = s.reporter
    WHERE s.dismissed IS NULL ORDER BY s.started, s.person, s.id`).all() as SessionRow[]
  const sights = maySeeEach(db, viewer, rows)
  const isSilent = silence(db, now, startedAt)
  const measured = new Map<string, number>() // sessions of the live reporters that say their memory, by machine
  const sessions: WallSession[] = []

  rows.forEach((row, i) => {
    if (sights[i] === 'none') return
    const mine = sights[i] === 'all'
    const body = JSON.parse(row.body_json) as Body
    const silent = isSilent(row)
    const crashed = row.crashed !== null
    const state: ShownState = crashed ? 'stopped' : silent ? 'no-signal' : row.state
    const machine = mine && row.machine_json !== null ? JSON.parse(row.machine_json) as MachineBody : undefined
    const cardId = machine && machineId(viewer, row.machine!)
    if (cardId && !crashed && !silent && row.bye === null && machine.load?.sessionsMemoryBytes !== undefined)
      measured.set(cardId, (measured.get(cardId) ?? 0) + 1)
    const { epic, command } = body
    // Field by field: what the contract gets later is nobody else's until it is added here.
    sessions.push({
      id: row.id,
      person: { id: row.person, name: row.name, ...(row.picture !== null && { picture: row.picture }) },
      mine,
      ...(mine && { kind: body.kind }),
      state,
      ...(mine && state !== 'no-signal' && row.reason !== null && { reason: row.reason }),
      since: iso(state === 'no-signal' ? row.last_seen : row.since),
      startedAt: iso(row.started),
      lastSeen: iso(row.last_seen),
      summary: body.summary,
      ...(row.project !== null && { project: row.project }),
      ...(row.repo !== null && { repo: row.repo }),
      ...(epic && { epic: { key: epic.key, ...(epic.title !== undefined && { title: epic.title }) } }),
      ...(command && {
        command: {
          name: command.name, works: command.works, startedAt: command.startedAt,
          ...(command.endedAt !== undefined && { endedAt: command.endedAt }),
        },
      }),
      ...(cardId && { machine: cardId }),
      ...(machine?.container && { container: machine.container }),
      ...(mine && body.place && { place: body.place }),
      ...(mine && body.details && { details: body.details }),
      canDismiss: mine && (silent || crashed),
    })
  })

  return {
    now: iso(now),
    machines: machinesOf(db, viewer, measured, isSilent),
    sessions,
    projects: projectsOf(db, viewer, sessions),
  }
}

// The viewer's own: nobody is told of another's machine.
function machinesOf(db: Db, viewer: string, measured: Map<string, number>, isSilent: IsSilent): WallMachine[] {
  const rows = db.prepare(`SELECT machine, machine_json, last_seen, bye FROM reporter
    WHERE person = ? AND machine_json IS NOT NULL ORDER BY last_seen DESC, rowid DESC`).all(viewer) as ReporterRow[]
  const byId = Map.groupBy(rows, row => machineId(viewer, row.machine))
  return [...byId].map(([id, reporters]) => card(id, reporters, measured.get(id) ?? 0, isSilent))
    .sort((a, b) => a.name.localeCompare(b.name))
}

// The viewer's projects, and those of the sessions they see. Where the viewer has no name for one, it
// stands under its id.
function projectsOf(db: Db, viewer: string, sessions: WallSession[]): Wall['projects'] {
  const listed = new Map(listProjects(db, viewer, { people: false }).map(p => [p.id, p]))
  const needed = new Set(sessions.flatMap(s => s.project ?? []))
  return [...new Set([...listed.keys(), ...needed])].flatMap((id) => {
    const { name = null, servers = [] } = listed.get(id) ?? {}
    if (name === null && !needed.has(id)) return []
    return [{ id, name: name ?? id, ...(servers.length && { servers }) }]
  })
}

// Hides one's own silent or crashed session from everybody. A silent one comes back with the next
// report of its reporter. Another's is answered like one that is not there.
export function dismiss(db: Db, viewer: string, id: string, now: number, startedAt: number): { project: string | null } {
  return tx(db, () => {
    const row = db.prepare(`SELECT s.project, s.crashed, r.last_seen, r.bye FROM session s
        JOIN reporter r ON r.person = s.person AND r.id = s.reporter
      WHERE s.person = ? AND s.id = ? AND s.dismissed IS NULL`).get(viewer, id) as
      { project: string | null; crashed: number | null; last_seen: number; bye: number | null } | undefined
    if (!row) throw new HttpError(404, 'This session is not there')
    if (row.crashed === null && !silence(db, now, startedAt)(row))
      throw new HttpError(409, 'This session still runs. It cannot be dismissed')
    db.prepare('UPDATE session SET dismissed = ? WHERE person = ? AND id = ?').run(now, viewer, id)
    return { project: row.project }
  })
}

// Whose sessions and machines something happens to, and in which project.
export type Touched = { person: string; project: string | null }

// Who was heard last before this goes, after the days an admin set.
export const silentSince = (db: Db, now: number): number => now - greyDays(db) * DAY

// For a query: whether the reporter r runs on the machine itself. See card.
const onMachine = (r: string) => `(${r}.machine IS NOT NULL AND ${r}.machine_json ->> '$.container' IS NULL
  AND ${r}.machine_json ->> '$.load.seenFrom' IS NOT 'vm')`
const sameMachine = (a: string, b: string) => `${a}.person = ${b}.person AND lower(${a}.machine) = lower(${b}.machine)`

// For a query: others on the machine of r were heard since :grey, and of those that know what the machine
// is, r was heard last. Its row stays for what it knows, also when nothing is heard from r any more.
export const KNOWS_MACHINE = `(${onMachine('r')}
  AND EXISTS (SELECT 1 FROM reporter o WHERE ${sameMachine('o', 'r')} AND o.id <> r.id AND o.last_seen >= :grey)
  AND NOT EXISTS (SELECT 1 FROM reporter o WHERE ${sameMachine('o', 'r')} AND ${onMachine('o')}
    AND (o.last_seen, o.rowid) > (r.last_seen, r.rowid)))`

// What has been kept long enough: crashed sessions after a day, silent ones and the machines that
// nothing is heard from after the days an admin set.
export function expired(db: Db, now: number) {
  const times = { grey: silentSince(db, now), crashed: now - CRASHED_STAYS }
  const sessions = db.prepare(`SELECT s.person, s.id, s.project FROM session s
      JOIN reporter r ON r.person = s.person AND r.id = s.reporter
    WHERE iif(s.crashed IS NULL, r.last_seen < :grey, s.crashed < :crashed)`).all(times) as (Touched & { id: string })[]
  // Their sessions are all among those above: a crash is heard from the reporter itself.
  const reporters = db.prepare(`SELECT person, id, NULL AS project FROM reporter r
    WHERE last_seen < :grey AND NOT ${KNOWS_MACHINE}`).all({ grey: times.grey }) as (Touched & { id: string })[]
  return { sessions, reporters }
}

// Those whose reporter fell silent after from and before now. Time alone does this, so no report
// tells of it.
export function turnedSilent(db: Db, from: number, now: number, startedAt: number): Touched[] {
  const wasSilent = silence(db, from, startedAt)
  const isSilent = silence(db, now, startedAt)
  const rows = db.prepare(`SELECT r.person, s.project, r.last_seen, r.bye FROM reporter r
      LEFT JOIN session s ON s.person = r.person AND s.reporter = r.id
    WHERE r.bye IS NULL AND r.last_seen < ?`)
    .all(now - SILENT_AFTER) as (Touched & { last_seen: number; bye: number | null })[]
  return rows.filter(r => isSilent(r) && !wasSilent(r))
}

// Removes what has expired, sign-ins and invitations that are past their time by more than a day, and
// after a day the reporters that said goodbye and have nothing on a wall, as `watchbill connect` leaves
// one each time. True when something of a wall went.
export function cleanUp(db: Db, now: number): boolean {
  return tx(db, () => {
    const { sessions, reporters } = expired(db, now)
    const session = db.prepare('DELETE FROM session WHERE person = ? AND id = ?')
    for (const { person, id } of sessions) session.run(person, id)
    for (const person of new Set(sessions.map(s => s.person))) dropPrivate(db, person)
    const reporter = db.prepare('DELETE FROM reporter WHERE person = ? AND id = ?')
    for (const { person, id } of reporters) reporter.run(person, id)
    // One that stays for what it knows of its machine is gone all the same, and no longer waited for.
    db.prepare(`UPDATE reporter AS r SET bye = last_seen
      WHERE bye IS NULL AND last_seen < :grey AND ${KNOWS_MACHINE}`).run({ grey: silentSince(db, now) })
    db.prepare(`DELETE FROM reporter AS r WHERE bye IS NOT NULL AND machine IS NULL AND last_seen < ?
      AND NOT EXISTS (SELECT 1 FROM session s WHERE s.person = r.person AND s.reporter = r.id)`).run(now - DAY)
    db.prepare('DELETE FROM signin WHERE expires < ?').run(now - DAY)
    db.prepare('DELETE FROM invitation WHERE expires < ?').run(now - DAY)
    return sessions.length + reporters.length > 0
  })
}
