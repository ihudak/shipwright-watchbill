// What a reporter and the server say to each other: the report and the Epic check.
// report.schema.json is written from this file with `npm run contract`.
// Times are ISO 8601 in UTC.
import { type Static, Type } from 'typebox'
import { Value } from 'typebox/value'

const closed = { additionalProperties: false } as const

// The limits live here, so that both sides of the contract have the same ones.
const Name = Type.String({ minLength: 1, maxLength: 300 }) // a name or a code
// An id or a key: visible ASCII without spaces, so that it is stored and compared as it is.
const Id = Type.String({ pattern: '^[!-~]{1,300}$' })
const Text = Type.String({ maxLength: 10_000 }) // free text; the server cuts it to what it shows
// [0-9] and not \d, which matches other digits too in the reporter's language.
const Time = Type.String({ pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{1,3})?Z$' })
// Random, so that it says nothing about the machine: a team server gets it too.
const Uuid = Type.String({ pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' })
const Percent = Type.Number({ minimum: 0, maximum: 100 })
// No number is larger than can be exact, or than can be true.
const Bytes = Type.Number({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
const Amount = Type.Number({ minimum: 0, maximum: 1e12 }) // costs, processors
const Count = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }) // counts and milliseconds
const Position = Type.Integer({ minimum: 0, maximum: 99 }) // a screen or a desktop

const Scope = Type.Union([Type.Literal('everything'), Type.Literal('work')])
const State = Type.Union([Type.Literal('working'), Type.Literal('needs-you'), Type.Literal('done'), Type.Literal('stopped')])
const ProjectStatus = Type.Union([Type.Literal('member'), Type.Literal('pending'), Type.Literal('removed')])

const Load = Type.Object({
  cpu: Percent,
  memory: Percent,
  disk: Percent,
  seenFrom: Type.Union([Type.Literal('host'), Type.Literal('vm')]),
  sessionsMemoryBytes: Type.Optional(Bytes),
}, closed)

const Container = Type.Object({
  name: Name,
  version: Type.Optional(Name),
  mode: Type.Optional(Name),
  cpus: Type.Optional(Amount),
  memoryBytes: Type.Optional(Bytes),
}, closed)

const Machine = Type.Object({
  name: Name,
  os: Name,
  arch: Name,
  cores: Count,
  memoryBytes: Bytes,
  load: Type.Optional(Load),
  container: Type.Optional(Container),
}, closed)

const CheckedProject = Type.Object({
  // From project.yml. Where there is none yet, 'addr:' and the SHA-256 of the address (scope 'everything' only).
  id: Id,
  name: Name,
  key: Type.Optional(Id),
  approval: Type.Optional(Type.Literal('admin')),
}, closed)

const ProjectRef = Type.Object({
  ...CheckedProject.properties,
  was: Type.Optional(Id), // the 'addr:' id it had before it got project.yml
  // Scope 'everything' only, as are the servers: all that this project is reported to.
  address: Type.Optional(Name),
  servers: Type.Optional(Type.Array(Name, { maxItems: 3 })),
}, closed)

const Epic = Type.Object({
  key: Id,
  title: Type.Optional(Text),
}, closed)

const Command = Type.Object({
  name: Name,
  works: Type.Boolean(),
  startedAt: Time,
  endedAt: Type.Optional(Time),
}, closed)

const Place = Type.Object({
  screen: Position,
  desktop: Position,
  order: Text,
}, closed)

const Limit = Type.Object({
  name: Name,
  percent: Percent,
  resetsAt: Type.Optional(Time),
  note: Type.Optional(Text),
}, closed)

const Details = Type.Object({
  folder: Type.Optional(Text),
  addedFolders: Type.Optional(Type.Array(Text, { maxItems: 20 })),
  branch: Type.Optional(Text),
  worktree: Type.Optional(Text),
  linesAdded: Type.Optional(Count),
  linesRemoved: Type.Optional(Count),
  uncommittedAdded: Type.Optional(Count),
  uncommittedRemoved: Type.Optional(Count),
  contextPercent: Type.Optional(Percent),
  contextWindow: Type.Optional(Count),
  tokensIn: Type.Optional(Count),
  tokensOut: Type.Optional(Count),
  costUsd: Type.Optional(Amount),
  model: Type.Optional(Name),
  effort: Type.Optional(Name),
  thinking: Type.Optional(Type.Boolean()),
  agent: Type.Optional(Name),
  account: Type.Optional(Name),
  plan: Type.Optional(Name),
  limits: Type.Optional(Type.Array(Limit, { maxItems: 20 })),
  claudeVersion: Type.Optional(Name),
  shipwrightVersion: Type.Optional(Name),
  name: Type.Optional(Text),
  runningMs: Type.Optional(Count),
}, closed)

const ReportedSession = Type.Object({
  id: Id,
  kind: Type.Union([Type.Literal('interactive'), Type.Literal('background')]),
  state: State,
  reason: Type.Optional(Text),
  since: Time,
  startedAt: Time,
  summary: Text,
  project: Type.Optional(Id), // the id of a ProjectRef
  epic: Type.Optional(Epic),
  command: Type.Optional(Command),
  // Scope 'everything' only, as are the details.
  place: Type.Optional(Place),
  details: Type.Optional(Details),
}, closed)

const Ended = Type.Object({
  id: Id,
  how: Type.Union([Type.Literal('closed'), Type.Literal('crashed')]),
  at: Time,
}, closed)

export const Report = Type.Object({
  v: Type.Literal(1),
  reporter: Type.Object({
    id: Uuid,
    seq: Count,
    version: Name,
    scope: Scope,
    bye: Type.Optional(Type.Literal(true)),
  }, closed),
  gitName: Type.Optional(Name),
  machine: Type.Optional(Machine), // scope 'everything' only
  projects: Type.Array(ProjectRef, { maxItems: 100 }),
  sessions: Type.Array(ReportedSession, { maxItems: 200 }),
  ended: Type.Array(Ended, { maxItems: 500 }), // each one is repeated for 10 minutes
}, closed)

export const ReportAnswer = Type.Object({
  ok: Type.Literal(true),
  stale: Type.Optional(Type.Literal(true)),
  projects: Type.Array(Type.Object({ id: Id, status: ProjectStatus }, closed), { maxItems: 100 }),
}, closed)

export const EpicCheck = Type.Object({
  v: Type.Literal(1),
  scope: Scope,
  project: CheckedProject,
  key: Id,
  sessionId: Id,
}, closed)

export const EpicCheckAnswer = Type.Object({
  status: ProjectStatus,
  others: Type.Array(Type.Object({
    person: Name,
    you: Type.Boolean(),
    command: Name,
    kind: Type.Union([Type.Literal('running'), Type.Literal('open'), Type.Literal('silent')]),
    since: Time,
    lastSeen: Time,
    machine: Type.Optional(Name),
  }, closed), { maxItems: 20 }),
}, closed)

export type Report = Static<typeof Report>
export type ReportAnswer = Static<typeof ReportAnswer>
export type EpicCheck = Static<typeof EpicCheck>
export type EpicCheckAnswer = Static<typeof EpicCheckAnswer>
export type State = Static<typeof State>
export type ProjectStatus = Static<typeof ProjectStatus>
export type Load = Static<typeof Load>
export type CheckedProject = Static<typeof CheckedProject>
export type ProjectRef = Static<typeof ProjectRef>
export type ReportedSession = Static<typeof ReportedSession>
export type Epic = Static<typeof Epic>
export type Command = Static<typeof Command>
export type Place = Static<typeof Place>
export type Details = Static<typeof Details>

// A project that one person alone knows: it has no project.yml, so its id stands for its address.
export const isPrivate = (id: string): boolean => id.startsWith('addr:')

// The schema, and the rules it does not hold. Every project that a session names is in the list.
// A report of scope 'work' goes to a team. Every session in it belongs to a project. It says nothing
// about the machine, the place, the details, the reason for a state (which can tell of a person's
// limits), or where a project lives, and names no private project, nor one that was private.
export function isAllowed(report: unknown): boolean {
  if (!Value.Check(Report, report)) return false
  const listed = new Set(report.projects.map(p => p.id))
  if (!report.sessions.every(s => s.project === undefined || listed.has(s.project))) return false
  if (report.reporter.scope === 'everything') return true
  return report.machine === undefined
    && report.sessions.every(s =>
      s.project !== undefined && s.place === undefined && s.details === undefined && s.reason === undefined)
    && report.projects.every(p =>
      !isPrivate(p.id) && p.was === undefined && p.address === undefined && p.servers === undefined)
}

export function isCheckAllowed(check: unknown): boolean {
  if (!Value.Check(EpicCheck, check)) return false
  return check.scope === 'everything' || !isPrivate(check.project.id)
}
