import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { Value } from 'typebox/value'
import { EpicCheck, EpicCheckAnswer, isAllowed, isCheckAllowed, Report, ReportAnswer } from '../../contract/report.ts'
import { writtenSchema } from '../../tools/write-schema.ts'

const json = (path: string) => JSON.parse(readFileSync(new URL(`../../contract/${path}`, import.meta.url), 'utf8'))
const example = (name: string): Report => json(`examples/${name}.json`)
const schemaFile = () => json('report.schema.json')

const everything = example('everything')
const work = example('work')
const machine = everything.machine!
const place = { screen: 1, desktop: 2, order: 'P1' }
const s = work.sessions[0]!
const p = work.projects[0]!
const otherProjects = work.projects.slice(1)
const privateProject = { id: 'addr:0123abc', name: 'Lantern' }

for (const f of ['everything', 'work', 'bye']) {
  test(`${f}.json fits the contract`, () => expect(Value.Check(Report, example(f))).toBe(true))
  test(`${f}.json is allowed`, () => expect(isAllowed(example(f))).toBe(true))
}

test('the examples cover what they are named for', () => {
  expect(everything.reporter.scope).toBe('everything')
  expect(work.reporter.scope).toBe('work')
  expect(example('bye').reporter.bye).toBe(true)
})

test('a work report with a machine, a place, details, an address, servers, or a private project does not fit', () => {
  for (const extra of [
    { machine },
    { sessions: [{ ...s, place }] },
    { sessions: [{ ...s, details: {} }] },
    { projects: [{ ...p, address: 'x' }, ...otherProjects] },
    { projects: [{ ...p, servers: ['https://home.example.com'] }, ...otherProjects] },
    { projects: [...work.projects, privateProject] },
    { projects: [{ ...p, was: privateProject.id }, ...otherProjects] },
  ])
    expect(isAllowed({ ...work, ...extra })).toBe(false)
})

test('a report of scope everything may carry all of them', () => {
  const report = {
    ...work,
    reporter: { ...work.reporter, scope: 'everything' },
    machine,
    sessions: [{ ...s, place, details: {} }],
    projects: [{ ...p, address: 'x', servers: ['https://home.example.com'] }],
  }
  expect(isAllowed(report)).toBe(true)
})

test('every project that a session names is in the list, in both scopes', () => {
  for (const report of [everything, work]) {
    const sessions = [{ ...report.sessions[0]!, project: 'unlisted' }]
    expect(Value.Check(Report, { ...report, sessions })).toBe(true)
    expect(isAllowed({ ...report, sessions })).toBe(false)
    expect(isAllowed({ ...report, projects: [] })).toBe(false)
  }
})

test('a work report names no private project, in a session either', () => {
  const report = { ...work, projects: [privateProject], sessions: [{ ...s, project: privateProject.id }] }
  expect(isAllowed(report)).toBe(false)
  expect(isAllowed({ ...report, reporter: { ...work.reporter, scope: 'everything' } })).toBe(true)
})

test('a work report has no session without a project', () => {
  const { project: _, ...loose } = s
  expect(isAllowed({ ...work, sessions: [loose] })).toBe(false)
  expect(isAllowed({ ...work, reporter: { ...work.reporter, scope: 'everything' }, sessions: [loose] })).toBe(true)
})

test('a work report gives no reason for a state', () => {
  const sessions = [{ ...s, reason: 'Usage limit until 21:00' }]
  expect(isAllowed({ ...work, sessions })).toBe(false)
  expect(isAllowed({ ...work, reporter: { ...work.reporter, scope: 'everything' }, sessions })).toBe(true)
})

test('the id of a reporter is a random UUID, so that it says nothing about the machine', () => {
  expect(Value.Check(Report, withValue('reporter.id', 'macbook-host'))).toBe(false)
})

test('the schema file needs no other reading of digits than 0 to 9', () => {
  expect(JSON.stringify(schemaFile())).not.toContain('\\\\d')
})

const check = { v: 1, scope: 'work', project: p, key: 'ORCH-010-03', sessionId: s.id }

test('an Epic check says nothing about where a project lives', () => {
  for (const extra of [{ address: 'x' }, { servers: ['https://home.example.com'] }, { was: privateProject.id }])
    for (const scope of ['everything', 'work'])
      expect(isCheckAllowed({ ...check, scope, project: { ...p, ...extra } })).toBe(false)
})

test('an Epic check of scope work names no private project', () => {
  expect(isCheckAllowed(check)).toBe(true)
  expect(isCheckAllowed({ ...check, project: privateProject })).toBe(false)
  expect(isCheckAllowed({ ...check, scope: 'everything', project: privateProject })).toBe(true)
  expect(isCheckAllowed({ ...check, scope: undefined })).toBe(false)
  expect(isCheckAllowed(undefined)).toBe(false)
})

test('a field that the contract does not name is refused at every depth', () => {
  const full = everything.sessions[0]!
  for (const extra of [
    { more: 1 },
    { reporter: { ...everything.reporter, more: 1 } },
    { machine: { ...machine, more: 1 } },
    { machine: { ...machine, load: { ...machine.load, more: 1 } } },
    { machine: { ...machine, container: { name: 'x', more: 1 } } },
    { projects: [{ ...everything.projects[0], more: 1 }] },
    { sessions: [{ ...full, more: 1 }] },
    { sessions: [{ ...full, epic: { key: 'LAMP-1-01', more: 1 } }] },
    { sessions: [{ ...full, command: { ...full.command, more: 1 } }] },
    { sessions: [{ ...full, place: { ...place, more: 1 } }] },
    { sessions: [{ ...full, details: { more: 1 } }] },
    { sessions: [{ ...full, details: { limits: [{ name: '5h', percent: 1, more: 1 }] } }] },
    { ended: [{ id: 'a', how: 'closed', at: '2026-12-31T10:00:00Z', more: 1 }] },
  ])
    expect(Value.Check(Report, { ...everything, ...extra })).toBe(false)
})

test('what is not a report is refused without a throw', () => {
  for (const value of [undefined, null, 'x', 1, [], {}]) expect(isAllowed(value)).toBe(false)
})

test('the answers and the Epic check fit their schemas and take nothing else', () => {
  const answer = { ok: true, stale: true, projects: [{ id: p.id, status: 'pending' }] }
  const others = {
    status: 'member',
    others: [{ person: 'Ana', you: false, command: 'design', kind: 'open', since: s.since, lastSeen: s.since }],
  }
  for (const [schema, value] of [[ReportAnswer, answer], [EpicCheck, check], [EpicCheckAnswer, others]] as const) {
    expect(Value.Check(schema, value)).toBe(true)
    expect(Value.Check(schema, { ...value, more: 1 })).toBe(false)
  }
})

// A report of scope everything with one value put where the path says.
function withValue(path: string, value: unknown): unknown {
  const report = structuredClone(everything)
  const keys = path.split('.')
  const last = keys.pop()!
  const at = keys.reduce<any>((object, key) => object[key], report)
  at[last] = value
  return report
}

const many = <T>(count: number, item: T): T[] => Array.from({ length: count }, () => item)
const first = everything.sessions[0]!
const limit = first.details!.limits![0]!

const refused: Record<string, [string, unknown][]> = {
  'a time that is not ISO 8601 in UTC': [
    ['sessions.0.since', 'yesterday'],
    ['sessions.0.startedAt', '2026-12-31T09:00:00+01:00'],
    ['sessions.0.command.startedAt', '2026-12-31 09:00:00Z'],
    ['sessions.0.command.endedAt', '2026-12-31T09:00Z'],
    ['sessions.0.details.limits.0.resetsAt', '2026-12-31'],
    ['ended.0.at', '2026-12-31T09:00:00.1234Z'],
  ],
  'a list that is too long': [
    ['sessions', many(201, first)],
    ['ended', many(501, everything.ended[0])],
    ['projects', many(101, everything.projects[0])], // the limit is 100
    ['sessions.0.details.limits', many(21, limit)],
    ['sessions.0.details.addedFolders', many(21, '/home/ana/dev/specs')],
    ['projects.0.servers', many(4, 'https://home.example.com')],
  ],
  'an id, a name, a key or a code that is too long or empty': [
    ['reporter.id', ''],
    ['sessions.0.id', 'x'.repeat(301)],
    ['projects.0.name', ''],
    ['projects.0.key', 'x'.repeat(301)],
    ['sessions.0.epic.key', ''],
    ['sessions.0.command.name', 'x'.repeat(301)],
    ['machine.name', ''],
    ['gitName', 'x'.repeat(301)],
  ],
  'free text that is too long': [
    'sessions.0.summary', 'sessions.0.reason', 'sessions.0.epic.title', 'sessions.0.place.order',
    'sessions.0.details.folder', 'sessions.0.details.addedFolders.0', 'sessions.0.details.branch',
    'sessions.0.details.worktree', 'sessions.0.details.name', 'sessions.0.details.limits.1.note',
  ].map((path): [string, unknown] => [path, 'x'.repeat(10_001)]),
  'a percentage outside 0 to 100': [
    ['machine.load.cpu', -1],
    ['machine.load.memory', 101],
    ['machine.load.disk', 101],
    ['sessions.0.details.contextPercent', 101],
    ['sessions.0.details.limits.0.percent', -1],
  ],
  'a negative count, size, cost or duration': [
    'machine.memoryBytes', 'machine.container.memoryBytes', 'machine.container.cpus',
    'machine.load.sessionsMemoryBytes', 'sessions.0.details.linesAdded', 'sessions.0.details.linesRemoved',
    'sessions.0.details.uncommittedAdded', 'sessions.0.details.uncommittedRemoved',
    'sessions.0.details.contextWindow', 'sessions.0.details.tokensIn', 'sessions.0.details.tokensOut',
    'sessions.0.details.costUsd', 'sessions.0.details.runningMs',
  ].map((path): [string, unknown] => [path, -1]),
  'a number that is not a whole number in its range': [
    ['reporter.seq', 1.5],
    ['reporter.seq', -1],
    ['machine.cores', 1.5],
    ['machine.cores', -1],
    ['sessions.0.place.screen', 100],
    ['sessions.0.place.screen', 1.5],
    ['sessions.0.place.desktop', -1],
    ['sessions.0.place.desktop', 100],
  ],
}

for (const [kind, cases] of Object.entries(refused))
  test(`${kind} is refused`, () => {
    for (const [path, value] of cases) expect(Value.Check(Report, withValue(path, value)), path).toBe(false)
  })

const ids = [
  'sessions.0.id', 'sessions.0.project', 'sessions.0.epic.key', 'ended.0.id', 'projects.0.id', 'projects.0.key',
  'projects.2.was',
]

test('an id or a key is visible ASCII without spaces', () => {
  for (const path of ids)
    for (const value of ['', 'a b', 'a\n', 'a\u0007', 'a\ud800', 'ä', 'x'.repeat(301)])
      expect(Value.Check(Report, withValue(path, value)), `${path} ${JSON.stringify(value)}`).toBe(false)
  for (const value of ['a b', 'a\ud800']) {
    for (const bad of [{ key: value }, { sessionId: value }, { project: { ...p, id: value } }, { project: { ...p, key: value } }])
      expect(isCheckAllowed({ ...check, ...bad }), JSON.stringify(bad)).toBe(false)
  }
})

const wholeNumbers = [
  'reporter.seq', 'machine.cores', 'machine.memoryBytes', 'machine.container.memoryBytes',
  'machine.load.sessionsMemoryBytes', 'sessions.0.details.linesAdded', 'sessions.0.details.linesRemoved',
  'sessions.0.details.uncommittedAdded', 'sessions.0.details.uncommittedRemoved',
  'sessions.0.details.contextWindow', 'sessions.0.details.tokensIn', 'sessions.0.details.tokensOut',
  'sessions.0.details.runningMs',
]
const otherNumbers = ['machine.container.cpus', 'sessions.0.details.costUsd']

test('a number that is too large to be exact, or to be true, is refused', () => {
  for (const [paths, most] of [[wholeNumbers, Number.MAX_SAFE_INTEGER], [otherNumbers, 1e12]] as const)
    for (const path of paths) {
      expect(Value.Check(Report, withValue(path, most)), path).toBe(true)
      for (const value of [most + 1, 1e300]) expect(Value.Check(Report, withValue(path, value)), path).toBe(false)
    }
})

test('the largest allowed values pass', () => {
  for (const [path, value] of [
    ['sessions', many(200, first)],
    ['sessions.0.id', 'x'.repeat(300)],
    ['sessions.0.summary', 'x'.repeat(10_000)],
    ['sessions.0.details.name', 'x'.repeat(5_000)],
    ['sessions.0.since', '2026-12-31T09:00:00.123Z'],
    ['sessions.0.place.desktop', 99],
    ['machine.load.cpu', 100],
  ] as const)
    expect(isAllowed(withValue(path, value)), path).toBe(true)
})

test('the times in the answer of the Epic check are ISO 8601 in UTC', () => {
  const other = { person: 'Ana', you: false, command: 'design', kind: 'open', since: s.since, lastSeen: s.since }
  for (const field of ['since', 'lastSeen'])
    expect(Value.Check(EpicCheckAnswer, { status: 'member', others: [{ ...other, [field]: 'now' }] })).toBe(false)
})

test('the schema file is what report.ts gives', () => expect(schemaFile()).toEqual(writtenSchema()))
