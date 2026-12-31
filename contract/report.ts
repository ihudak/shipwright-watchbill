// What a reporter and the server say to each other: the report and the Epic check.
// report.schema.json is written from this file with `npm run contract`.
// Times are ISO 8601 in UTC.
import { type Static, Type } from 'typebox'
import { Value } from 'typebox/value'

const closed = { additionalProperties: false } as const

const Scope = Type.Union([Type.Literal('everything'), Type.Literal('work')])
const State = Type.Union([Type.Literal('working'), Type.Literal('needs-you'), Type.Literal('done'), Type.Literal('stopped')])
const ProjectStatus = Type.Union([Type.Literal('member'), Type.Literal('pending'), Type.Literal('removed')])

const Load = Type.Object({
  cpu: Type.Number(),
  memory: Type.Number(),
  disk: Type.Number(),
  seenFrom: Type.Union([Type.Literal('host'), Type.Literal('vm')]),
  sessionsMemoryBytes: Type.Optional(Type.Number()),
}, closed)

const Container = Type.Object({
  name: Type.String(),
  version: Type.Optional(Type.String()),
  mode: Type.Optional(Type.String()),
  cpus: Type.Optional(Type.Number()),
  memoryBytes: Type.Optional(Type.Number()),
}, closed)

const Machine = Type.Object({
  name: Type.String(),
  os: Type.String(),
  arch: Type.String(),
  cores: Type.Integer(),
  memoryBytes: Type.Number(),
  load: Type.Optional(Load),
  container: Type.Optional(Container),
}, closed)

const ProjectRef = Type.Object({
  // From project.yml. Where there is none yet, 'addr:' and the SHA-256 of the address (scope 'everything' only).
  id: Type.String(),
  name: Type.String(),
  key: Type.Optional(Type.String()),
  approval: Type.Optional(Type.Literal('admin')),
  was: Type.Optional(Type.String()),
  // Scope 'everything' only, as are the servers: all that this project is reported to.
  address: Type.Optional(Type.String()),
  servers: Type.Optional(Type.Array(Type.String())),
}, closed)

const Epic = Type.Object({
  key: Type.String(),
  title: Type.Optional(Type.String()),
}, closed)

const Command = Type.Object({
  name: Type.String(),
  works: Type.Boolean(),
  startedAt: Type.String(),
  endedAt: Type.Optional(Type.String()),
}, closed)

const Place = Type.Object({
  screen: Type.Integer(),
  desktop: Type.Integer(),
  order: Type.String(),
}, closed)

const Limit = Type.Object({
  name: Type.String(),
  percent: Type.Number(),
  resetsAt: Type.Optional(Type.String()),
  note: Type.Optional(Type.String()),
}, closed)

const Details = Type.Object({
  folder: Type.Optional(Type.String()),
  addedFolders: Type.Optional(Type.Array(Type.String())),
  branch: Type.Optional(Type.String()),
  worktree: Type.Optional(Type.String()),
  linesAdded: Type.Optional(Type.Integer()),
  linesRemoved: Type.Optional(Type.Integer()),
  uncommittedAdded: Type.Optional(Type.Integer()),
  uncommittedRemoved: Type.Optional(Type.Integer()),
  contextPercent: Type.Optional(Type.Number()),
  contextWindow: Type.Optional(Type.Integer()),
  tokensIn: Type.Optional(Type.Integer()),
  tokensOut: Type.Optional(Type.Integer()),
  costUsd: Type.Optional(Type.Number()),
  model: Type.Optional(Type.String()),
  effort: Type.Optional(Type.String()),
  thinking: Type.Optional(Type.Boolean()),
  agent: Type.Optional(Type.String()),
  account: Type.Optional(Type.String()),
  plan: Type.Optional(Type.String()),
  limits: Type.Optional(Type.Array(Limit)),
  claudeVersion: Type.Optional(Type.String()),
  shipwrightVersion: Type.Optional(Type.String()),
  name: Type.Optional(Type.String()),
  runningMs: Type.Optional(Type.Integer()),
}, closed)

const ReportedSession = Type.Object({
  id: Type.String(),
  kind: Type.Union([Type.Literal('interactive'), Type.Literal('background')]),
  state: State,
  reason: Type.Optional(Type.String()),
  since: Type.String(),
  startedAt: Type.String(),
  summary: Type.String(),
  project: Type.Optional(Type.String()), // the id of a ProjectRef
  epic: Type.Optional(Epic),
  command: Type.Optional(Command),
  // Scope 'everything' only, as are the details.
  place: Type.Optional(Place),
  details: Type.Optional(Details),
}, closed)

const Ended = Type.Object({
  id: Type.String(),
  how: Type.Union([Type.Literal('closed'), Type.Literal('crashed')]),
  at: Type.String(),
}, closed)

export const Report = Type.Object({
  v: Type.Literal(1),
  reporter: Type.Object({
    id: Type.String(),
    seq: Type.Integer(),
    version: Type.String(),
    scope: Scope,
    bye: Type.Optional(Type.Literal(true)),
  }, closed),
  gitName: Type.Optional(Type.String()),
  machine: Type.Optional(Machine), // scope 'everything' only
  projects: Type.Array(ProjectRef),
  sessions: Type.Array(ReportedSession),
  ended: Type.Array(Ended), // each one is repeated for 10 minutes
}, closed)

export const ReportAnswer = Type.Object({
  ok: Type.Literal(true),
  stale: Type.Optional(Type.Literal(true)),
  projects: Type.Array(Type.Object({ id: Type.String(), status: ProjectStatus }, closed)),
}, closed)

export const EpicCheck = Type.Object({
  v: Type.Literal(1),
  project: ProjectRef,
  key: Type.String(),
  sessionId: Type.String(),
}, closed)

export const EpicCheckAnswer = Type.Object({
  status: ProjectStatus,
  others: Type.Array(Type.Object({
    person: Type.String(),
    you: Type.Boolean(),
    command: Type.String(),
    kind: Type.Union([Type.Literal('running'), Type.Literal('open'), Type.Literal('silent')]),
    since: Type.String(),
    lastSeen: Type.String(),
    machine: Type.Optional(Type.String()),
  }, closed)),
}, closed)

export type Report = Static<typeof Report>
export type ReportAnswer = Static<typeof ReportAnswer>
export type EpicCheck = Static<typeof EpicCheck>
export type EpicCheckAnswer = Static<typeof EpicCheckAnswer>
export type State = Static<typeof State>
export type ProjectStatus = Static<typeof ProjectStatus>
export type Load = Static<typeof Load>
export type ProjectRef = Static<typeof ProjectRef>
export type ReportedSession = Static<typeof ReportedSession>
export type Epic = Static<typeof Epic>
export type Command = Static<typeof Command>
export type Place = Static<typeof Place>
export type Details = Static<typeof Details>

// The schema, and the rule it does not hold: a report of scope 'work' goes to a team,
// so it says nothing about the machine, the place, the details, or where a project lives.
export function isAllowed(report: unknown): boolean {
  if (!Value.Check(Report, report)) return false
  if (report.reporter.scope === 'everything') return true
  return report.machine === undefined
    && report.sessions.every(s => s.place === undefined && s.details === undefined)
    && report.projects.every(p => p.address === undefined && p.servers === undefined)
}
