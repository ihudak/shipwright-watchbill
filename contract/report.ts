// What a reporter and the server say to each other: the report and the Epic check.
// report.schema.json is written from this file with `npm run contract`.
// Times are ISO 8601 in UTC.
import { type Static, type TSchema, Type } from 'typebox'
import { Value } from 'typebox/value'

const closed = { additionalProperties: false } as const

// Every change of the format is a new version, a field more too: a server refuses what it does not
// know, so that nothing reaches a team by mistake.
const Version = Type.Literal(1)
export const VERSIONS: number[] = [Version.const] // all that this server knows

// The limits live here, so that both sides of the contract have the same ones. A description says in
// words what a pattern means: a refusal quotes it.
const Name = Type.String({ minLength: 1, maxLength: 300 }) // a name or a code
// An id or a key: visible ASCII without spaces, so that it is stored and compared as it is. An address
// with the id . or .. would lead somewhere else.
const Id = Type.String({
  pattern: '^(?!\\.{1,2}$)[!-~]{1,300}$',
  description: '1 to 300 visible ASCII characters without spaces, and not . or ..',
})
const Text = Type.String({ maxLength: 10_000 }) // free text; the server cuts it to what it shows
// [0-9] and not \d, which matches other digits too in the reporter's language.
const Time = Type.String({
  pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{1,3})?Z$',
  description: 'a time in UTC such as 2027-01-31T14:05:00Z',
})
// Random, so that it says nothing about the machine: a team server gets it too.
const Uuid = Type.String({
  pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
  description: 'a random UUID in small letters',
})
// What two sessions of one Claude account have in common, and nobody can read: never an address.
const AccountId = Type.String({ pattern: '^[0-9a-f]{16}$', description: '16 hex digits in small letters' })
// ISO 4217
const Currency = Type.String({ pattern: '^[A-Z]{3}$', description: 'three capital letters such as EUR' })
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
  sessionsMemoryBytes: Type.Optional(Bytes), // of this reporter's own sessions, and of no other's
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
  diskBytes: Type.Optional(Bytes), // the whole size of the disk of which load.disk says how full it is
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

// What a limit means for the work is in window and model, and what a budget is in the two amounts: name and
// note are texts for a person, out of which nobody reads anything.
const Limit = Type.Object({
  name: Name,
  // What it is of. Without it, nobody concludes anything from the limit.
  window: Type.Optional(Type.Union([Type.Literal('5h'), Type.Literal('7d'), Type.Literal('month')])),
  model: Type.Optional(Name), // where it holds for this model alone
  percent: Percent,
  resetsAt: Type.Optional(Time), // it may have passed: then the limit has started again
  // Of a budget: what is spent of it, and how much it is.
  spent: Type.Optional(Amount),
  budget: Type.Optional(Amount),
  currency: Type.Optional(Currency), // USD where it is missing
  note: Type.Optional(Text),
}, closed)

const Details = Type.Object({
  folder: Type.Optional(Text),
  repo: Type.Optional(Name), // where the agent makes its changes now, by the rules of the session's repo
  addedFolders: Type.Optional(Type.Array(Text, { maxItems: 20 })),
  branch: Type.Optional(Text),
  worktree: Type.Optional(Text),
  linesAdded: Type.Optional(Count),
  linesRemoved: Type.Optional(Count),
  uncommittedAdded: Type.Optional(Count),
  uncommittedRemoved: Type.Optional(Count),
  // Of compactAt, or of contextWindow where Claude does not compact by itself, or is older than 2.1.336.
  contextPercent: Type.Optional(Percent),
  contextWindow: Type.Optional(Count), // the model's
  compactAt: Type.Optional(Count), // near this many tokens Claude summarizes the conversation by itself
  compactSet: Type.Optional(Count), // the size that the person has set for it, where another one is in force
  autoCompact: Type.Optional(Type.Boolean()), // false where that is switched off
  tokensIn: Type.Optional(Count), // what stands in the context now
  tokensOut: Type.Optional(Count),
  costUsd: Type.Optional(Amount),
  model: Type.Optional(Name),
  effort: Type.Optional(Name),
  thinking: Type.Optional(Type.Boolean()),
  agent: Type.Optional(Name),
  account: Type.Optional(Name),
  accountId: Type.Optional(AccountId), // a hash of the ids of the account and its organization
  organization: Type.Optional(Name), // of the account
  plan: Type.Optional(Name), // a text for a person
  limits: Type.Optional(Type.Array(Limit, { maxItems: 20 })),
  limitsAt: Type.Optional(Time), // when the limits were read
  claudeVersion: Type.Optional(Name),
  shipwrightVersion: Type.Optional(Name),
  name: Type.Optional(Text),
  title: Type.Optional(Text), // the one that Claude made up, where nobody named the session
  runningMs: Type.Optional(Count),
}, closed)

const ReportedSession = Type.Object({
  id: Id,
  kind: Type.Union([Type.Literal('interactive'), Type.Literal('background')]),
  state: State,
  // Why it waits for its person or has stopped. Scope 'everything' only: others never read it.
  reason: Type.Optional(Text),
  since: Time,
  startedAt: Time,
  // What the person typed after the place in the session's name, without a leading P<number>, or the
  // whole name that they typed where it has no place; else the command and the Epic's title, such as
  // 'design, Export of reading lists'; else empty. Others read it. So it is never a title that Claude
  // made up, which can come from other work, and never a reason.
  summary: Text,
  project: Type.Optional(Id), // the id of a ProjectRef
  // The repository of the Shipwright command that belongs to the project, which everybody who sees the
  // session reads: its name alone, or for a folder in no repository the last part of its path. See
  // reportFault. Where the changes are made now is details.repo.
  repo: Type.Optional(Name),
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
  v: Version,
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
  v: Version,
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

// Why a message is refused: the rule that it breaks, and the first field that breaks it. It never
// repeats what was sent, which can be private and can end in a log.
export type Fault = { error: string; field?: string; versions?: number[] }

// What is used of the schemas above.
type Schema = {
  type?: string; const?: unknown; anyOf?: Schema[]; description?: string
  properties?: Record<string, Schema>; required?: string[]; items?: Schema; maxItems?: number
  minLength?: number; maxLength?: number; minimum?: number; maximum?: number
}

const either = new Intl.ListFormat('en-GB', { type: 'disjunction' })

// What a value has to be, in words.
function ruleOf(s: Schema): string {
  if (s.description !== undefined) return s.description
  if (s.anyOf) return either.format(s.anyOf.map(ruleOf))
  if ('const' in s) return String(s.const)
  switch (s.type) {
    case 'object': return 'an object'
    case 'array': return `a list of at most ${s.maxItems} entries`
    case 'boolean': return 'true or false'
    case 'integer': return `a whole number from ${s.minimum} to ${s.maximum}`
    case 'number': return `a number from ${s.minimum} to ${s.maximum}`
    default: return `a text of ${s.minLength ? `${s.minLength} to` : 'at most'} ${s.maxLength} characters`
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// The first field that does not fit, in the order of the contract. at: the path of the value, and name:
// how a sentence calls it.
function misfit(schema: Schema, value: unknown, at = '', name = at): Fault | undefined {
  const fault = (rule: string): Fault => ({ ...(at && { field: at }), error: `${name} ${rule}` })
  const { properties, items } = schema
  if (properties && isObject(value)) {
    for (const [key, child] of Object.entries(properties)) {
      const path = at ? `${at}.${key}` : key
      if (value[key] !== undefined) {
        const inside = misfit(child, value[key], path)
        if (inside) return inside
      } else if (schema.required?.includes(key)) return { field: path, error: `${path} is missing` }
    }
    const unknown = Object.keys(value).find(key => !Object.hasOwn(properties, key))
    if (unknown === undefined) return
    // What looks like no name of a field may be anything, so it is not repeated.
    if (!/^[a-z]\w{0,40}$/i.test(unknown)) return fault('has a field that the format does not have')
    const path = at ? `${at}.${unknown}` : unknown
    return { field: path, error: `${path} is a field that the format does not have` }
  }
  if (items && Array.isArray(value) && value.length <= schema.maxItems!) {
    for (const [i, item] of value.entries()) {
      const inside = misfit(items, item, `${at}[${i}]`)
      if (inside) return inside
    }
    return
  }
  if (!Value.Check(schema as TSchema, value)) return fault(`has to be ${ruleOf(schema)}`)
}

// The version comes first: in another one, all else can be right.
function formFault(schema: TSchema, message: unknown, what: string): Fault | undefined {
  const v = isObject(message) ? message.v : undefined
  if (Number.isSafeInteger(v) && !VERSIONS.includes(v as number))
    return { error: `This server does not know version ${v} of the ${what}`, field: 'v', versions: VERSIONS }
  if (Value.Check(schema, message)) return
  return misfit(schema as Schema, message, '', `The ${what}`) ?? { error: `The ${what} is not valid` }
}

// What looks like a path or an address, and no name. Its start and the dots are looked at without what
// cannot be seen.
function isPlace(name: string): boolean {
  const seen = name.replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '').trim()
  return /[/\\:]/.test(name) || seen.startsWith('~') || seen === '.' || seen === '..'
}

const NOT_FOR_A_TEAM = 'is not allowed with scope work'

const privateFault = (field: string): Fault =>
  ({ field, error: `${field} begins with addr:, which ${NOT_FOR_A_TEAM}` })

// The first of these fields that is there.
function teamFault(value: object, fields: string[], at = ''): Fault | undefined {
  const found = fields.find(name => (value as Record<string, unknown>)[name] !== undefined)
  if (found !== undefined) return { field: at + found, error: `${at}${found} ${NOT_FOR_A_TEAM}` }
}

// The schema, and the rules it does not hold. Every project that a session names is in the list.
// A repository is no path and no address, in either scope: a reporter that sends one by mistake would
// else give a team the folders of a person.
// A report of scope 'work' goes to a team. Every session in it belongs to a project. It says nothing
// about the machine, the place, the details, the reason for a state (which can tell of a person's
// limits), or where a project lives, and names no private project, nor one that was private.
export function reportFault(message: unknown): Fault | undefined {
  const fault = formFault(Report, message, 'report')
  if (fault) return fault
  const report = message as Report
  const work = report.reporter.scope === 'work'
  const listed = new Set<string>()
  if (work) {
    const machine = teamFault(report, ['machine'])
    if (machine) return machine
  }
  for (const [i, project] of report.projects.entries()) {
    listed.add(project.id)
    if (!work) continue
    if (isPrivate(project.id)) return privateFault(`projects[${i}].id`)
    const where = teamFault(project, ['was', 'address', 'servers'], `projects[${i}].`)
    if (where) return where
  }
  for (const [i, session] of report.sessions.entries()) {
    const field = `sessions[${i}].project`
    if (session.project !== undefined && !listed.has(session.project))
      return { field, error: `${field} has to be the id of an entry in projects` }
    const names = [['repo', session.repo], ['details.repo', session.details?.repo]] as const
    const place = names.find(([, name]) => name !== undefined && isPlace(name))
    if (place) {
      const at = `sessions[${i}].${place[0]}`
      return { field: at, error: `${at} has to be a name alone, not a path or an address` }
    }
    if (!work) continue
    if (session.project === undefined) return { field, error: `${field} is missing, which ${NOT_FOR_A_TEAM}` }
    const own = teamFault(session, ['reason', 'place', 'details'], `sessions[${i}].`)
    if (own) return own
  }
}

export function checkFault(message: unknown): Fault | undefined {
  const fault = formFault(EpicCheck, message, 'check')
  if (fault) return fault
  const { scope, project } = message as EpicCheck
  if (scope === 'work' && isPrivate(project.id)) return privateFault('project.id')
}

export const isAllowed = (report: unknown): boolean => reportFault(report) === undefined
export const isCheckAllowed = (check: unknown): boolean => checkFault(check) === undefined
