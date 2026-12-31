// The design's test that is not optional: what each person gets to know of what Ana reports.
import { describe, expect, test } from 'vitest'
import { isAllowed, Report } from '../../contract/report.ts'
import { applyReport } from '../../server/intake.ts'
import { resolveProject, setStatus } from '../../server/projects.ts'
import { signedIn, startApp } from '../helpers.ts'

const t0 = Date.parse('2026-12-31T10:00:00Z')

type Schema = {
  type?: string; const?: unknown; anyOf?: Schema[]; items?: Schema; pattern?: string; maximum?: number
  properties?: Record<string, Schema>
}

// A report with every field of the contract, each text a marker of its own and each number a value of
// its own. It is made from the schema, so a field that is added later is in it.
function markedReport() {
  const texts = new Map<string, string>() // path -> what stands there
  const numbers = new Map<string, number>()
  let n = 0

  function fill(schema: Schema, path: string): unknown {
    if ('const' in schema) return schema.const
    if (schema.anyOf) return fill(schema.anyOf[0]!, path)
    if (schema.type === 'object')
      return Object.fromEntries(Object.entries(schema.properties!)
        .map(([name, child]) => [name, fill(child, path ? `${path}.${name}` : name)]))
    if (schema.type === 'array') return [fill(schema.items!, path)]
    if (schema.type === 'boolean') return true
    if (schema.type === 'integer' || schema.type === 'number') {
      n += 1
      const max = schema.maximum ?? Infinity
      const value = max === 100 ? 61 + n / 1000 : max === 99 ? 60 + n : 7_310_000 + n
      numbers.set(path, value)
      return value
    }
    if (schema.type !== 'string') throw new Error(`The test cannot fill ${path}`)
    n += 1
    const unique = String(n).padStart(3, '0')
    let value = `MARK(${path})`
    if (schema.pattern?.includes('T[0-9]')) value = `2001-02-03T04:05:06.${unique}Z`
    else if (schema.pattern?.includes('-[0-9a-f]{4}')) value = `00000000-0000-4000-8000-000000000${unique}`
    else if (schema.pattern && schema.pattern !== '^[!-~]{1,300}$') throw new Error(`The test cannot fill ${path}`)
    texts.set(path, value)
    return value
  }

  const report = fill(Report as unknown as Schema, '') as Report
  delete report.reporter.bye // or there would be no sessions
  report.sessions[0]!.project = report.projects[0]!.id
  texts.set('sessions.project', texts.get('projects.id')!)
  return { report, texts, numbers }
}

// What a member of the project gets to know of Ana's session. Everything else is Ana's alone.
const FOR_MEMBERS = [
  'projects.id', 'projects.name', 'sessions.id', 'sessions.project', 'sessions.summary', 'sessions.epic.key',
  'sessions.epic.title', 'sessions.command.name', 'sessions.since', 'sessions.startedAt', 'sessions.command.startedAt',
  'sessions.command.endedAt',
]

// Every value in the answer, however deep.
function leaves(value: unknown): unknown[] {
  if (value === null || typeof value !== 'object') return [value]
  return Object.values(value).flatMap(leaves)
}

// The paths of the report whose value is in the answer. A number of two digits is in many a time, so it
// counts only where it stands by itself.
function found(answer: unknown, { texts, numbers }: ReturnType<typeof markedReport>): string[] {
  const values = leaves(answer)
  const strings = values.filter(v => typeof v === 'string')
  const inText = (needle: string) => strings.some(s => s.includes(needle))
  return [
    ...[...texts].filter(([, text]) => inText(text)).map(([path]) => path),
    ...[...numbers].filter(([, number]) => values.includes(number) || (String(number).length >= 4 && inText(String(number)))).map(([path]) => path),
  ].sort()
}

async function setUp() {
  let now = t0
  const { app, db } = await startApp({ now: () => now })
  const people = {
    ana: signedIn(app, 'Ana'), marko: signedIn(app, 'Marko'), admin: signedIn(app, { name: 'Admin', admin: true }),
    pending: signedIn(app, 'Pending'), removed: signedIn(app, 'Removed'), unrelated: signedIn(app, 'Unrelated'),
  }
  const marked = markedReport()
  const { report } = marked
  expect(isAllowed(report)).toBe(true)
  const { id, key } = report.projects[0]!
  applyReport(db, people.ana.id, report, now)
  const join = (who: { id: string }, name: string) => resolveProject(db, who.id, { id, name, key }, now)
  // The report says that joining needs the admin, so Ana waits too until let in.
  setStatus(db, id, people.ana.id, 'member', { by: people.admin.id })
  join(people.marko, 'Theirs')
  setStatus(db, id, people.marko.id, 'member', { by: people.admin.id })
  join(people.pending, 'Theirs')
  join(people.removed, 'Theirs')
  setStatus(db, id, people.removed.id, 'removed', { by: people.admin.id })
  // Ana reports again, so that hers is the name of the project that was reported last.
  let seq = report.reporter.seq
  const send = (more: Partial<typeof report>) =>
    applyReport(db, people.ana.id, { ...report, reporter: { ...report.reporter, seq: ++seq }, ...more }, now)
  send({})

  const get = async (who: keyof typeof people, url: string) => {
    const res = await app.inject({ url, headers: { cookie: people[who].cookie } })
    expect(res.statusCode).toBe(200)
    return res.json()
  }
  const crash = () => send(
    { sessions: [], ended: [{ id: report.sessions[0]!.id, how: 'crashed', at: '2026-12-31T10:00:00Z' }] })
  return { people, marked, get, crash, later: (ms: number) => { now += ms }, id }
}

test('the report of the test has a value in every field of the contract', () => {
  const { texts, numbers } = markedReport()
  expect([...texts.keys()]).toContain('sessions.details.limits.note')
  expect([...numbers.keys()]).toContain('machine.load.sessionsMemoryBytes')
  expect(new Set(numbers.values()).size).toBe(numbers.size)
})

const MOMENTS = {
  'while it works': () => {},
  'when it is silent': (s: Awaited<ReturnType<typeof setUp>>) => s.later(121_000),
  'when it crashed': (s: Awaited<ReturnType<typeof setUp>>) => { s.crash() },
}

describe.each(Object.entries(MOMENTS))('the wall %s', (_, moment) => {
  test.each(['marko', 'admin'] as const)('tells %s what a team may know, and Ana\'s name', async (who) => {
    const s = await setUp()
    moment(s)
    const wall = await s.get(who, '/api/v1/wall')
    // A silent session says since when its reporter is silent, and a crashed one since when it is.
    const since = wall.sessions[0].state === 'working' ? [] : ['sessions.since']
    expect(found(wall, s.marked)).toEqual(FOR_MEMBERS.filter(p => !since.includes(p)).sort())
    expect(wall.sessions).toHaveLength(1)
    expect(wall.sessions[0].person.name).toBe('Ana')
    expect(wall.sessions[0]).not.toHaveProperty('reason')
    expect(Object.keys(wall.sessions[0]).filter(k => ['machine', 'container', 'place', 'details'].includes(k))).toEqual([])
    expect(wall.machines).toEqual([])
  })

  test.each(['pending', 'removed', 'unrelated'] as const)('tells %s nothing', async (who) => {
    const s = await setUp()
    moment(s)
    const wall = await s.get(who, '/api/v1/wall')
    // Who reported the project themselves know its id from that.
    expect(found(wall, s.marked).filter(p => !['projects.id', 'sessions.project'].includes(p))).toEqual([])
    expect(wall.sessions).toEqual([])
    expect(wall.machines).toEqual([])
    expect(JSON.stringify(wall)).not.toContain('Ana')
    expect(wall.projects).toEqual(who === 'unrelated' ? [] : [{ id: s.id, name: 'Theirs' }])
  })
})

test('Ana sees what she reported, so that the markers can be found at all', async () => {
  const s = await setUp()
  const seen = found(await s.get('ana', '/api/v1/wall'), s.marked)
  expect(seen).toEqual(expect.arrayContaining([
    ...FOR_MEMBERS, 'sessions.reason', 'sessions.details.folder', 'sessions.details.costUsd', 'sessions.place.screen',
    'machine.name', 'machine.load.cpu', 'machine.memoryBytes', 'machine.container.name', 'projects.servers',
  ]))
})

describe('the list of projects', () => {
  test.each(['marko', 'admin'] as const)('tells %s the project\'s name and no more', async (who) => {
    const s = await setUp()
    const list = await s.get(who, '/api/v1/projects')
    expect(found(list, s.marked)).toEqual(['projects.id', 'projects.name', 'sessions.project'])
  })

  test.each(['pending', 'removed', 'unrelated'] as const)('tells %s nothing', async (who) => {
    const s = await setUp()
    const list = await s.get(who, '/api/v1/projects')
    expect(found(list, s.marked).filter(p => !['projects.id', 'sessions.project'].includes(p))).toEqual([])
  })
})
