import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { Value } from 'typebox/value'
import { EpicCheck, EpicCheckAnswer, isAllowed, Report, ReportAnswer } from '../../contract/report.ts'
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

for (const f of ['everything', 'work', 'bye']) {
  test(`${f}.json fits the contract`, () => expect(Value.Check(Report, example(f))).toBe(true))
  test(`${f}.json is allowed`, () => expect(isAllowed(example(f))).toBe(true))
}

test('the examples cover what they are named for', () => {
  expect(everything.reporter.scope).toBe('everything')
  expect(work.reporter.scope).toBe('work')
  expect(example('bye').reporter.bye).toBe(true)
})

test('a work report with a machine, a place, details, an address, or servers does not fit', () => {
  for (const extra of [
    { machine },
    { sessions: [{ ...s, place }] },
    { sessions: [{ ...s, details: {} }] },
    { projects: [{ ...p, address: 'x' }] },
    { projects: [{ ...p, servers: ['https://home.example.com'] }] },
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
    expect(isAllowed({ ...everything, ...extra })).toBe(false)
})

test('what is not a report is refused without a throw', () => {
  for (const value of [undefined, null, 'x', 1, [], {}]) expect(isAllowed(value)).toBe(false)
})

test('the answers and the Epic check fit their schemas and take nothing else', () => {
  const answer = { ok: true, stale: true, projects: [{ id: p.id, status: 'pending' }] }
  const check = { v: 1, project: p, key: 'ORCH-010-03', sessionId: s.id }
  const others = {
    status: 'member',
    others: [{ person: 'Ana', you: false, command: 'design', kind: 'open', since: s.since, lastSeen: s.since }],
  }
  for (const [schema, value] of [[ReportAnswer, answer], [EpicCheck, check], [EpicCheckAnswer, others]] as const) {
    expect(Value.Check(schema, value)).toBe(true)
    expect(Value.Check(schema, { ...value, more: 1 })).toBe(false)
  }
})

test('the schema file is what report.ts gives', () => expect(schemaFile()).toEqual(writtenSchema()))
