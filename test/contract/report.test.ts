import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { Value } from 'typebox/value'
import {
  checkFault, EpicCheck, EpicCheckAnswer, isAllowed, isCheckAllowed, Report, ReportAnswer, reportFault, VERSIONS,
} from '../../contract/report.ts'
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

test('a summary is what the person typed, else the command and the title of the Epic, else empty', () => {
  for (const { summary, reason, details, command, epic, place } of [...everything.sessions, ...work.sessions]) {
    const typed = details?.name?.replace(/^S\d+D\d+(P\d+)? ?/, '')
    if (typed !== undefined) expect(summary).toBe(typed)
    else if (!place && command && epic?.title) expect(summary).toBe(`${command.name}, ${epic.title}`)
    expect([reason, details?.title]).not.toContain(summary)
  }
  // And one that has nothing of it, where the title that Claude made up stands apart.
  expect(everything.sessions.filter(one => one.summary === '').map(one => one.details?.title)).toEqual([expect.any(String)])
})

test('a usage limit names no time, which the limit that is full has', () => {
  const stopped = everything.sessions.filter(one => one.reason?.startsWith('Usage limit'))
  expect(stopped.map(one => [one.reason, one.details?.limits?.find(l => l.percent === 100)?.resetsAt]))
    .toEqual([['Usage limit', '2026-12-31T20:00:00Z']])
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

test('the size of the disk may be there or not, and goes to no team', () => {
  const { diskBytes, ...without } = machine
  expect(diskBytes).toEqual(expect.any(Number))
  expect(isAllowed({ ...everything, machine: without })).toBe(true)
  expect(reportFault({ ...work, machine: { ...without, diskBytes } }))
    .toEqual({ field: 'machine', error: 'machine is not allowed with scope work' })
})

test('of the account there is a hash, its organization, and when its limits were read, each of them optional', () => {
  const { accountId, organization, limitsAt, ...without } = everything.sessions[0]!.details!
  expect([accountId, organization, limitsAt]).toEqual([expect.stringMatching(/^[0-9a-f]{16}$/), expect.any(String), expect.any(String)])
  for (const more of [{}, { accountId }, { organization }, { limitsAt }]) {
    const sessions = [{ ...s, details: { ...without, ...more } }]
    expect(reportFault({ ...work, reporter: { ...work.reporter, scope: 'everything' }, sessions })).toBeUndefined()
    expect(reportFault({ ...work, sessions }))
      .toEqual({ field: 'sessions[0].details', error: 'sessions[0].details is not allowed with scope work' })
  }
})

test('where Claude compacts, and whether it does, each of them optional', () => {
  const details = (more: object) => reportFault({
    ...work, reporter: { ...work.reporter, scope: 'everything' }, sessions: [{ ...s, details: { contextPercent: 61, ...more } }],
  })
  for (const more of [{}, { compactAt: 400_000 }, { autoCompact: false }, { compactAt: 400_000, autoCompact: true }, { compactAt: 400_000, compactSet: 1_000_000 }])
    expect(details(more), JSON.stringify(more)).toBeUndefined()
  expect(details({ autoCompact: 'off' })).toMatchObject({ field: 'sessions[0].details.autoCompact' })
  // The examples show a session of each kind, whose percentage is one of the right size.
  const all = everything.sessions.flatMap(one => one.details?.contextPercent === undefined ? [] : one.details)
  expect(all.map(d => d.autoCompact)).toEqual([true, false])
  expect(all.map(d => d.compactSet)).toEqual([1_000_000, undefined])
  for (const d of all)
    expect(d.tokensIn! / (d.autoCompact ? d.compactAt! : d.contextWindow!) * 100).toBeCloseTo(d.contextPercent!)
})

test('a limit says what it is of, whose model it is for, and amounts, each of them optional', () => {
  const given = { ...everything, sessions: [{ ...s, details: {} }] } as typeof everything
  const allowed = (limit: object) => reportFault({
    ...given, projects: work.projects, sessions: [{ ...s, details: { limits: [{ name: 'x', percent: 1, ...limit }] } }],
  })
  for (const more of [{}, { window: '5h' }, { window: '7d', model: 'Opus' }, { window: 'month', spent: 42.42, budget: 500, currency: 'EUR' }, { spent: 1 }])
    expect(allowed(more), JSON.stringify(more)).toBeUndefined()
  const field = (name: string) => `sessions[0].details.limits[0].${name}`
  for (const window of ['', '5 h', '1h', 5])
    expect(allowed({ window })).toEqual({ field: field('window'), error: `${field('window')} has to be 5h, 7d or month` })
  for (const currency of ['', 'eur', 'EURO', '€', 'E1R', 'EUR\n'])
    expect(allowed({ currency }), JSON.stringify(currency))
      .toEqual({ field: field('currency'), error: `${field('currency')} has to be three capital letters such as EUR` })
  // The examples show each of them.
  const all = everything.sessions.flatMap(one => one.details?.limits ?? [])
  expect(new Set(all.map(l => l.window))).toEqual(new Set(['5h', '7d', 'month', undefined]))
  expect(all.filter(l => l.model)).toHaveLength(1)
  expect(all.find(l => l.window === 'month')).toMatchObject({ spent: expect.any(Number), budget: expect.any(Number), currency: 'EUR' })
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
    ['sessions.0.details.limitsAt', '2026-12-31 09:00:00Z'],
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
    ['sessions.0.details.organization', ''],
    ['sessions.0.details.organization', 'x'.repeat(301)],
    ['sessions.0.details.limits.0.model', ''],
    ['sessions.0.details.limits.0.model', 'x'.repeat(301)],
  ],
  'an account that is no hash of 16 hex digits in small letters': [
    '', 'ana@example.com', '0f3a77c11d2e4a5', '0f3a77c11d2e4a5b8', '0F3A77C11D2E4A5B', '0f3a77c1-1d2e-4a', 'x'.repeat(16),
  ].map((value): [string, unknown] => ['sessions.0.details.accountId', value]),
  'free text that is too long': [
    'sessions.0.summary', 'sessions.0.reason', 'sessions.0.epic.title', 'sessions.0.place.order',
    'sessions.0.details.folder', 'sessions.0.details.addedFolders.0', 'sessions.0.details.branch',
    'sessions.0.details.worktree', 'sessions.0.details.name', 'sessions.0.details.title',
    'sessions.0.details.limits.1.note',
  ].map((path): [string, unknown] => [path, 'x'.repeat(10_001)]),
  'a percentage outside 0 to 100': [
    ['machine.load.cpu', -1],
    ['machine.load.memory', 101],
    ['machine.load.disk', 101],
    ['sessions.0.details.contextPercent', 101],
    ['sessions.0.details.limits.0.percent', -1],
  ],
  'a negative count, size, cost or duration': [
    'machine.memoryBytes', 'machine.diskBytes', 'machine.container.memoryBytes', 'machine.container.cpus',
    'machine.load.sessionsMemoryBytes', 'sessions.0.details.linesAdded', 'sessions.0.details.linesRemoved',
    'sessions.0.details.uncommittedAdded', 'sessions.0.details.uncommittedRemoved',
    'sessions.0.details.contextWindow', 'sessions.0.details.compactAt', 'sessions.0.details.compactSet', 'sessions.0.details.tokensIn',
  'sessions.0.details.tokensOut',
    'sessions.0.details.costUsd', 'sessions.0.details.runningMs',
    'sessions.0.details.limits.0.spent', 'sessions.0.details.limits.0.budget',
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
    for (const value of ['', '.', '..', 'a b', 'a\n', 'a\u0007', 'a\ud800', 'ä', 'x'.repeat(301)])
      expect(Value.Check(Report, withValue(path, value)), `${path} ${JSON.stringify(value)}`).toBe(false)
  for (const value of ['...', '.a', 'a.']) expect(Value.Check(Report, withValue('sessions.0.id', value)), value).toBe(true)
  for (const value of ['a b', 'a\ud800', '.', '..']) {
    for (const bad of [{ key: value }, { sessionId: value }, { project: { ...p, id: value } }, { project: { ...p, key: value } }])
      expect(isCheckAllowed({ ...check, ...bad }), JSON.stringify(bad)).toBe(false)
  }
})

const wholeNumbers = [
  'reporter.seq', 'machine.cores', 'machine.memoryBytes', 'machine.diskBytes', 'machine.container.memoryBytes',
  'machine.load.sessionsMemoryBytes', 'sessions.0.details.linesAdded', 'sessions.0.details.linesRemoved',
  'sessions.0.details.uncommittedAdded', 'sessions.0.details.uncommittedRemoved',
  'sessions.0.details.contextWindow', 'sessions.0.details.compactAt', 'sessions.0.details.compactSet', 'sessions.0.details.tokensIn',
  'sessions.0.details.tokensOut', 'sessions.0.details.runningMs',
]
const otherNumbers = [
  'machine.container.cpus', 'sessions.0.details.costUsd',
  'sessions.0.details.limits.0.spent', 'sessions.0.details.limits.0.budget',
]

test('a number that is too large to be exact, or to be true, is refused', () => {
  for (const [paths, most] of [[wholeNumbers, Number.MAX_SAFE_INTEGER], [otherNumbers, 1e12]] as const)
    for (const path of paths) {
      expect(Value.Check(Report, withValue(path, most)), path).toBe(true)
      for (const value of [most + 1, 1e300]) expect(Value.Check(Report, withValue(path, value)), path).toBe(false)
    }
})

describe('a refusal names the first wrong field and the rule', () => {
  test.each<[string, unknown, string, string]>([
    ['reporter.id', 'macbook-host', 'reporter.id', 'has to be a random UUID in small letters'],
    ['reporter.seq', -1, 'reporter.seq', 'has to be a whole number from 0 to 9007199254740991'],
    ['reporter.scope', 'all', 'reporter.scope', 'has to be everything or work'],
    ['machine.name', '', 'machine.name', 'has to be a text of 1 to 300 characters'],
    ['machine.load.cpu', 101, 'machine.load.cpu', 'has to be a number from 0 to 100'],
    ['machine', 'macbook', 'machine', 'has to be an object'],
    ['projects.1.name', undefined, 'projects[1].name', 'is missing'],
    ['projects.0.servers', many(4, 'https://home.example.com'), 'projects[0].servers', 'has to be a list of at most 3 entries'],
    ['sessions.3.id', '..', 'sessions[3].id',
      'has to be 1 to 300 visible ASCII characters without spaces, and not . or ..'],
    ['sessions.3.state', 'idle', 'sessions[3].state', 'has to be working, needs-you, done or stopped'],
    ['sessions.3.since', 'yesterday', 'sessions[3].since', 'has to be a time in UTC such as 2027-01-31T14:05:00Z'],
    ['sessions.3.summary', 'x'.repeat(10_001), 'sessions[3].summary', 'has to be a text of at most 10000 characters'],
    ['sessions.0.details.contextPercent', 140, 'sessions[0].details.contextPercent', 'has to be a number from 0 to 100'],
    ['sessions.0.details.thinking', 'on', 'sessions[0].details.thinking', 'has to be true or false'],
    ['sessions.0.details.accountId', 'ana@example.com', 'sessions[0].details.accountId', 'has to be 16 hex digits in small letters'],
    ['sessions.0.details.limits.1.percent', null, 'sessions[0].details.limits[1].percent', 'has to be a number from 0 to 100'],
    ['sessions.0.details.addedFolders.0', 7, 'sessions[0].details.addedFolders[0]', 'has to be a text of at most 10000 characters'],
    ['sessions.0.details.more', 1, 'sessions[0].details.more', 'is a field that the format does not have'],
    ['ended', {}, 'ended', 'has to be a list of at most 500 entries'],
  ])('%s = %j', (path, value, field, rule) => {
    expect(reportFault(withValue(path, value))).toEqual({ field, error: `${field} ${rule}` })
  })

  test('of several it is the first in the order of the contract', () => {
    const report = structuredClone(everything) as any
    report.more = 1
    report.sessions[2].since = 'now'
    report.sessions[1].details.contextPercent = -5
    expect(reportFault(report)).toMatchObject({ field: 'sessions[1].details.contextPercent' })
  })

  test('between the fields, in both scopes', () => {
    const report = { ...work, sessions: [s, { ...s, project: 'unlisted' }] }
    const fault = { field: 'sessions[1].project', error: 'sessions[1].project has to be the id of an entry in projects' }
    expect(reportFault(report)).toEqual(fault)
    expect(reportFault({ ...report, reporter: { ...work.reporter, scope: 'everything' } })).toEqual(fault)
  })

  test.each<[object, string]>([
    [{ machine }, 'machine'],
    [{ projects: [p, { ...otherProjects[0], address: 'https://git.example.com/secret' }] }, 'projects[1].address'],
    [{ projects: [{ ...p, servers: [] }, ...otherProjects] }, 'projects[0].servers'],
    [{ projects: [{ ...p, was: privateProject.id }, ...otherProjects] }, 'projects[0].was'],
    [{ sessions: [s, { ...s, place }] }, 'sessions[1].place'],
    [{ sessions: [{ ...s, details: {} }] }, 'sessions[0].details'],
    [{ sessions: [{ ...s, reason: 'Usage limit until 21:00' }] }, 'sessions[0].reason'],
  ])('what a team may not get: %j', (extra, field) => {
    expect(reportFault({ ...work, ...extra })).toEqual({ field, error: `${field} is not allowed with scope work` })
  })

  test('a team gets no private project, and no session without a project', () => {
    expect(reportFault({ ...work, projects: [...work.projects, privateProject] }))
      .toEqual({ field: 'projects[2].id', error: 'projects[2].id begins with addr:, which is not allowed with scope work' })
    const { project: _, ...loose } = s
    expect(reportFault({ ...work, sessions: [s, loose] }))
      .toEqual({ field: 'sessions[1].project', error: 'sessions[1].project is missing, which is not allowed with scope work' })
  })

  test('of an Epic check', () => {
    expect(checkFault(check)).toBeUndefined()
    expect(checkFault({ ...check, key: 'with space' })).toMatchObject({ field: 'key' })
    expect(checkFault({ ...check, project: { ...p, was: 'x' } }))
      .toEqual({ field: 'project.was', error: 'project.was is a field that the format does not have' })
    expect(checkFault({ ...check, project: privateProject }))
      .toEqual({ field: 'project.id', error: 'project.id begins with addr:, which is not allowed with scope work' })
  })

  test('what is no object at all, or has a version that is no number', () => {
    for (const value of [undefined, null, 'x', 1, []]) {
      expect(reportFault(value)).toEqual({ error: 'The report has to be an object' })
      expect(checkFault(value)).toEqual({ error: 'The check has to be an object' })
    }
    expect(reportFault({})).toEqual({ field: 'v', error: 'v is missing' })
    expect(reportFault({ ...work, v: '2' })).toEqual({ field: 'v', error: 'v has to be 1' })
  })

  test('a version that is not known is said before all else, with those that are', () => {
    for (const v of [0, 2]) {
      expect(reportFault({ v, more: 1 }))
        .toEqual({ field: 'v', error: `This server does not know version ${v} of the report`, versions: [1] })
      expect(checkFault({ ...check, v }))
        .toEqual({ field: 'v', error: `This server does not know version ${v} of the check`, versions: [1] })
    }
    expect(VERSIONS).toEqual([1])
  })

  test('it never repeats what was sent, and a name that looks like no field stands for nothing', () => {
    const secret = 'wbp secret'
    for (const path of ['reporter.scope', 'machine', 'projects.0.key', 'sessions.0.state', 'sessions.0.since', 'sessions.0.epic.key'])
      expect(JSON.stringify(reportFault(withValue(path, secret))), path).not.toContain(secret)
    expect(reportFault({ ...everything, [secret]: 1 })).toEqual({ error: 'The report has a field that the format does not have' })
    expect(reportFault(withValue(`sessions.0.epic.${secret}`, 1)))
      .toEqual({ field: 'sessions[0].epic', error: 'sessions[0].epic has a field that the format does not have' })
  })

  test('there is one wherever the schema refuses', () => {
    for (const [path, value] of Object.values(refused).flat()) {
      const field = path.replace(/\.(\d+)/g, '[$1]')
      expect(reportFault(withValue(path, value))?.field, path).toBe(field)
    }
  })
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

test.each(['bookstore-api', 'notes', 'My Notes (old)', '.github', '...', 'a~b', 'x'.repeat(300)])(
  'the repository of a session, %s, is a name and goes to both scopes', (repo) => {
    for (const scope of ['everything', 'work'])
      expect(isAllowed({ ...work, reporter: { ...work.reporter, scope }, sessions: [{ ...s, repo }] })).toBe(true)
  })

test.each([
  '/home/ana/dev/bookstore-api', 'dev/bookstore-api', 'bookstore-api/', '~/bookstore-api', 'C:\\Users\\ana\\orchard-app',
  'team\\orchard-app', 'https://git.example.com/team/orchard-app.git', 'git@git.example.com:team/orchard-app',
  'ssh://git.example.com', 'https:\\\\git.example.com', 'git@git.example.com:x', 'C:', 'orchard:app', '~', '~marko', '.', '..',
  ' .. ', '\u200B~marko', '.\u0007.',
])('a repository that is a path or an address, %s, is refused in both scopes, and not repeated', (repo) => {
  for (const scope of ['everything', 'work']) {
    const report = { ...work, reporter: { ...work.reporter, scope }, sessions: [{ ...s, repo }] }
    expect(reportFault(report)).toEqual({
      field: 'sessions[0].repo', error: 'sessions[0].repo has to be a name alone, not a path or an address',
    })
  }
})

test('the repository has the length of a name', () => {
  for (const repo of ['', 'x'.repeat(301), 5]) {
    expect(reportFault({ ...work, sessions: [{ ...s, repo }] }))
      .toEqual({ field: 'sessions[0].repo', error: 'sessions[0].repo has to be a text of 1 to 300 characters' })
  }
})

test('the examples name a repository', () => {
  for (const { repo } of [...everything.sessions, ...work.sessions]) expect(repo).toEqual(expect.any(String))
})

test('the repository of now is the owner\'s, by the same rules, and no team gets it', () => {
  const own = { ...everything, sessions: [{ ...everything.sessions[0]!, details: { repo: 'notes' } }] }
  expect(isAllowed(own)).toBe(true)
  for (const repo of ['/home/ana/notes', 'git@git.example.com:x', '..', '~marko']) {
    expect(reportFault({ ...own, sessions: [{ ...own.sessions[0]!, details: { repo } }] })).toEqual({
      field: 'sessions[0].details.repo', error: 'sessions[0].details.repo has to be a name alone, not a path or an address',
    })
  }
  expect(isAllowed({ ...work, sessions: [{ ...s, details: { repo: 'notes' } }] })).toBe(false)
})
