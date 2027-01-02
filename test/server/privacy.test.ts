// The design's test that is not optional: what each person gets to know of what Ana reports.
import { createHash } from 'node:crypto'
import { PassThrough } from 'node:stream'
import { describe, expect, test } from 'vitest'
import { isAllowed, Report } from '../../contract/report.ts'
import { applyReport } from '../../server/intake.ts'
import { createKey } from '../../server/keys.ts'
import { resolveProject, setStatus } from '../../server/projects.ts'
import { post, signedIn, startApp } from '../helpers.ts'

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
    if (schema.anyOf) {
      // Of fixed words one is as good as another. What else a union can hold has to be filled here first.
      if (!schema.anyOf.every(s => 'const' in s)) throw new Error(`The test cannot fill ${path}`)
      return schema.anyOf[0]!.const
    }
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
    else if (schema.pattern === '^[0-9a-f]{16}$') value = `0000000000000${unique}`
    else if (schema.pattern === '^[A-Z]{3}$') value = 'QXZ' // no currency, and in no other value
    else if (schema.pattern && schema.pattern !== '^(?!\\.{1,2}$)[!-~]{1,300}$') throw new Error(`The test cannot fill ${path}`)
    texts.set(path, value)
    return value
  }

  const report = fill(Report as unknown as Schema, '') as Report
  delete report.reporter.bye // or there would be no sessions
  report.sessions[0]!.project = report.projects[0]!.id
  texts.set('sessions.project', texts.get('projects.id')!)
  return { report, texts, numbers }
}

// The paths of the fields of a schema, and of those of a value. A list adds nothing to a path.
function fieldsOf(schema: Schema, path = ''): string[] {
  if (schema.anyOf) return [...new Set(schema.anyOf.flatMap(s => fieldsOf(s, path)))]
  if (schema.items) return fieldsOf(schema.items, path)
  if (!schema.properties) return [path]
  return Object.entries(schema.properties)
    .flatMap(([name, child]) => fieldsOf(child, path ? `${path}.${name}` : name))
}

function keysOf(value: unknown, path = ''): string[] {
  if (value === null || typeof value !== 'object') return [path]
  const entries = Array.isArray(value)
    ? value.map(item => ['', item] as const) : Object.entries(value)
  if (!entries.length) return [path]
  return [...new Set(entries.flatMap(([name, item]) =>
    keysOf(item, path && name ? `${path}.${name}` : path || name)))].sort()
}

// Every key of a colleague's wall. A field more, of whatever kind, is one too many.
const WALL_KEYS = [
  'now', 'machines', 'projects.id', 'projects.name',
  ...['id', 'person.id', 'person.name', 'mine', 'state', 'since', 'startedAt', 'lastSeen', 'summary', 'project',
    'repo', 'epic.key', 'epic.title', 'command.name', 'command.works', 'command.startedAt', 'command.endedAt', 'canDismiss',
  ].map(key => `sessions.${key}`),
].sort()

const LIST_KEYS = {
  marko: ['id', 'name', 'status', 'servers'],
  admin: ['id', 'name', 'status', 'servers', 'approval',
    ...['id', 'name', 'status', 'letIn', 'admin', 'hasKey', 'keyMatches', 'saysApproval', 'reportedName'].map(k => `people.${k}`)],
}

// What a member of the project gets to know of Ana's session. Everything else is Ana's alone.
const FOR_MEMBERS = [
  'projects.id', 'projects.name', 'sessions.id', 'sessions.project', 'sessions.summary', 'sessions.repo', 'sessions.epic.key',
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
  // Asks who else is on the Epic of Ana's session, as a session of the person's own.
  const check = async (who: keyof typeof people) => {
    const { key: api } = createKey(db, people[who].id, 'mini', now)
    const res = await post(app, '/api/v1/epic-check', {
      v: 1, scope: 'everything', project: { id, name: 'Theirs', key }, key: report.sessions[0]!.epic!.key,
      sessionId: 'asking',
    }, { authorization: `Bearer ${api}` })
    expect(res.statusCode).toBe(200)
    return res.json()
  }
  return { app, people, marked, get, check, crash, later: (ms: number) => { now += ms }, id }
}

test('the report of the test has a value in every field of the contract', () => {
  const { report, numbers } = markedReport()
  // But for the goodbye, with which there would be no sessions.
  expect(keysOf(report)).toEqual(fieldsOf(Report as unknown as Schema).filter(f => f !== 'reporter.bye').sort())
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
    expect(keysOf(wall)).toEqual(WALL_KEYS)
    expect(wall.sessions).toHaveLength(1)
    expect(wall.sessions[0]).toMatchObject({ mine: false, canDismiss: false })
    expect(wall.sessions[0].person.name).toBe('Ana')
    expect(wall.sessions[0]).not.toHaveProperty('reason')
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

test('why a session waits and the title that Claude made up are its owner\'s alone', async () => {
  const { app, db } = await startApp({ now: () => t0 })
  const [ana, marko, admin] = [signedIn(app, 'Ana'), signedIn(app, 'Marko'), signedIn(app, { name: 'Admin', admin: true })]
  const project = { id: '3f2b8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b10', name: 'Orchard', key: 'wbp_example-orchard' }
  const since = '2026-12-31T09:00:00Z'
  const res = await post(app, '/api/v1/report', {
    v: 1, reporter: { id: '4c1a8f3e-92d7-4b05-bc6e-27a0f5d1983b', seq: 1, version: '1', scope: 'everything' },
    projects: [project], ended: [],
    sessions: [{
      id: 'a', kind: 'interactive', state: 'stopped', since, startedAt: since, project: project.id, summary: '',
      reason: 'Usage limit until 21:00', details: { title: 'Pricing of Lantern', folder: '/home/ana/lantern' },
    }],
  }, { authorization: `Bearer ${createKey(db, ana.id, 'mini', t0).key}` })
  expect(res.json()).toMatchObject({ ok: true })
  resolveProject(db, marko.id, project, t0)
  const wall = async (who: { cookie: string }) =>
    (await app.inject({ url: '/api/v1/wall', headers: { cookie: who.cookie } })).json()
  expect((await wall(ana)).sessions).toMatchObject(
    [{ summary: '', reason: 'Usage limit until 21:00', details: { title: 'Pricing of Lantern' } }])
  for (const who of [marko, admin]) {
    const theirs = await wall(who)
    expect(theirs.sessions).toMatchObject([{ id: 'a', state: 'stopped', summary: '' }])
    expect(JSON.stringify(theirs)).not.toMatch(/Usage limit|Pricing|Lantern|lantern/)
  }
})

test('Ana sees what she reported, so that the markers can be found at all', async () => {
  const s = await setUp()
  const seen = found(await s.get('ana', '/api/v1/wall'), s.marked)
  expect(seen).toEqual(expect.arrayContaining([
    ...FOR_MEMBERS, 'sessions.reason', 'sessions.details.title', 'sessions.details.folder', 'sessions.details.costUsd', 'sessions.details.accountId',
    'sessions.details.organization', 'sessions.details.limitsAt', 'sessions.place.screen',
    'machine.name', 'machine.load.cpu', 'machine.memoryBytes', 'machine.diskBytes', 'machine.container.name', 'projects.servers',
  ]))
})

// The repository is a name alone, and the folder and the branch stay with their owner.
test('of a session in a folder, the others get the repository and nothing of the path', async () => {
  const { app, db, lines } = await startApp({ now: () => t0 })
  const [ana, marko, admin, unrelated] = [signedIn(app, 'Ana'), signedIn(app, 'Marko'),
    signedIn(app, { name: 'Admin', admin: true }), signedIn(app, 'Unrelated')]
  const project = { id: '3f2b8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b10', name: 'Orchard', key: 'wbp_example-orchard' }
  const since = '2026-12-31T09:00:00Z'
  const { key } = createKey(db, ana.id, 'mini', t0)
  const report = (seq: number, repo: string, scope = 'everything') => post(app, '/api/v1/report', {
    v: 1, reporter: { id: '4c1a8f3e-92d7-4b05-bc6e-27a0f5d1983b', seq, version: '1', scope },
    projects: [project], ended: [],
    sessions: [{
      id: 'a', kind: 'interactive', state: 'working', since, startedAt: since, project: project.id, summary: '', repo,
      epic: { key: 'ORCH-1' }, command: { name: 'fix', works: true, startedAt: since },
      // Where the changes are made now: the owner's alone.
      ...(scope === 'everything' && {
        details: { repo: 'diary', folder: '/home/ana/secret-place/orchard-app', branch: 'fix/ORCH-1' },
      }),
    }],
  }, { authorization: `Bearer ${key}` })
  expect((await report(1, 'orchard-app')).statusCode).toBe(200)
  resolveProject(db, marko.id, project, t0)

  // The live updates: the line of each, as the browser would read it.
  const heard = (who: { id: string; cookie: string }) => {
    const stream = new PassThrough()
    let text = ''
    stream.on('data', (chunk) => { text += chunk })
    const token = createHash('sha256').update(who.cookie.split('=')[1]!).digest('hex')
    app.events.open(who.id, token, stream)
    return () => text
  }
  const [toMarko, toAdmin, toUnrelated] = [heard(marko), heard(admin), heard(unrelated)]
  expect((await report(2, 'bookstore-web')).statusCode).toBe(200)
  for (const line of [toMarko(), toAdmin()]) expect(line).toBe(':\n\nevent: change\ndata: \n\n')
  expect(toUnrelated()).toBe(':\n\n')

  const answers = async (who: { id: string; cookie: string }) => {
    const get = async (url: string) => (await app.inject({ url, headers: { cookie: who.cookie } })).body
    const check = await post(app, '/api/v1/epic-check',
      { v: 1, scope: 'work', project, key: 'ORCH-1', sessionId: 'asking' },
      { authorization: `Bearer ${createKey(db, who.id, 'mini', t0).key}` })
    return { wall: await get('/api/v1/wall'), projects: await get('/api/v1/projects'), check: check.body }
  }
  for (const who of [marko, admin]) {
    const { wall, projects, check } = await answers(who)
    expect(JSON.parse(wall).sessions).toMatchObject([{ id: 'a', repo: 'bookstore-web' }])
    expect(wall + projects + check).not.toMatch(/home|secret-place|orchard-app|fix\/ORCH|diary/)
    expect(projects + check).not.toContain('bookstore-web')
  }
  // Not the check: whoever knows the project's key joins by asking, and is then no stranger.
  for (const url of ['/api/v1/wall', '/api/v1/projects']) {
    const { body } = await app.inject({ url, headers: { cookie: unrelated.cookie } })
    expect(body).not.toMatch(/bookstore-web|secret-place/)
  }

  // A path in the field is refused, in both scopes, and neither kept nor written down.
  for (const scope of ['everything', 'work']) {
    const res = await report(3, '/home/ana/secret-place', scope)
    expect(res.statusCode).toBe(400)
    expect(res.body).not.toContain('secret-place')
  }
  expect(lines.join()).not.toContain('secret-place')
  expect((await answers(marko)).wall).not.toContain('secret-place')

  // On a server that gets scope work, its owner has the name alone too.
  expect((await report(4, 'bookstore-api', 'work')).statusCode).toBe(200)
  const own = (await app.inject({ url: '/api/v1/wall', headers: { cookie: ana.cookie } })).body
  expect(JSON.parse(own).sessions).toMatchObject([{ mine: true, repo: 'bookstore-api' }])
  expect(own).not.toMatch(/home|secret-place|details/)
})

describe('the list of projects', () => {
  test.each(['marko', 'admin'] as const)('tells %s the project\'s name and no more', async (who) => {
    const s = await setUp()
    const list = await s.get(who, '/api/v1/projects')
    expect(found(list, s.marked)).toEqual(['projects.id', 'projects.name', 'sessions.project'])
    expect(keysOf(list)).toEqual([...LIST_KEYS[who]].sort())
  })

  test('a trial tells an admin who comes and who goes, and no more', async () => {
    const s = await setUp()
    const res = await s.app.inject({
      method: 'DELETE', url: `/api/v1/projects/${encodeURIComponent(s.id)}?trial=1`, headers: { cookie: s.people.admin.cookie },
    })
    expect(found(res.json(), s.marked)).toEqual([])
    expect(keysOf(res.json())).toEqual(['approval.after', 'approval.before',
      ...['after', 'before', 'id', 'name', 'stillSees'].map(key => `changes.${key}`), 'key'])
  })

  test.each(['pending', 'removed', 'unrelated'] as const)('tells %s nothing', async (who) => {
    const s = await setUp()
    const list = await s.get(who, '/api/v1/projects')
    expect(found(list, s.marked).filter(p => !['projects.id', 'sessions.project'].includes(p))).toEqual([])
  })
})

describe('the Epic check', () => {
  const ENTRY = ['person', 'you', 'command', 'kind', 'since', 'lastSeen'].map(key => `others.${key}`)

  test.each(['marko', 'admin'] as const)('tells %s who is on it, and no machine', async (who) => {
    const s = await setUp()
    const answer = await s.check(who)
    // The command of the report has ended, so since says when.
    expect(found(answer, s.marked)).toEqual(['sessions.command.endedAt', 'sessions.command.name'])
    expect(keysOf(answer)).toEqual([...ENTRY, 'status'].sort())
    expect(answer).toMatchObject({ status: 'member', others: [{ person: 'Ana', you: false, kind: 'open' }] })
  })

  test.each(['pending', 'removed', 'unrelated'] as const)('tells %s nothing', async (who) => {
    const s = await setUp()
    const status = who === 'removed' ? 'removed' : 'pending'
    expect(await s.check(who)).toEqual({ status, others: [] })
  })

  test('tells Ana her own, with the machine, so that the markers can be found at all', async () => {
    const s = await setUp()
    const answer = await s.check('ana')
    expect(found(answer, s.marked)).toEqual(['machine.name', 'sessions.command.endedAt', 'sessions.command.name'])
    expect(answer.others[0]).toMatchObject({ you: true })
  })
})
