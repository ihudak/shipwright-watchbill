import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { type Db, dryRun, openDb, tx } from '../../server/db.ts'
import { addPerson, everyRow, memoryDb } from '../helpers.ts'

let dir: string
let file: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'watchbill-'))
  file = join(dir, 'watchbill.db')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const count = (db: Db, table: string) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n
const pragma = (db: Db, name: string) => Object.values(db.prepare(`PRAGMA ${name}`).get()!)[0]

test('opening twice keeps the data', () => {
  const first = openDb(file)
  addPerson(first)
  first.close()
  const second = openDb(file)
  expect(count(second, 'person')).toBe(1)
  expect(pragma(second, 'user_version')).toBe(1)
  second.close()
})

test('a database file uses WAL and checks foreign keys', () => {
  const db = openDb(file)
  expect(pragma(db, 'journal_mode')).toBe('wal')
  expect(pragma(db, 'foreign_keys')).toBe(1)
  expect(() => db.prepare("INSERT INTO signin (token, person, expires) VALUES ('t', 'nobody', 0)").run())
    .toThrow('FOREIGN KEY')
  db.close()
})

test('a database from a newer Watchbill is refused and left as it is', () => {
  const newer = new DatabaseSync(file)
  newer.exec('PRAGMA user_version = 99')
  newer.close()
  expect(() => openDb(file)).toThrow('This database is from a newer Watchbill')
  const after = new DatabaseSync(file)
  expect(pragma(after, 'user_version')).toBe(99)
  expect(pragma(after, 'journal_mode')).toBe('delete')
  after.close()
})

test('deleting a person deletes all that is theirs', () => {
  const db = memoryDb()
  const ana = addPerson(db, 'Ana')
  const marko = addPerson(db, 'Marko')
  db.prepare("INSERT INTO project (id, created) VALUES ('LAMP', 0)").run()
  for (const person of [ana, marko]) {
    db.prepare("INSERT INTO identity (issuer, subject, person) VALUES ('https://id.example.com', ?, ?)").run(person, person)
    db.prepare('INSERT INTO signin (token, person, expires) VALUES (?, ?, 0)').run(person, person)
    db.prepare("INSERT INTO api_key (id, person, name, hash, created) VALUES (?, ?, 'mini', ?, 0)").run(person, person, person)
    db.prepare("INSERT INTO member (project, person) VALUES ('LAMP', ?)").run(person)
    db.prepare("INSERT INTO reporter (id, person, seq, last_seen) VALUES ('r1', ?, 1, 0)").run(person)
    db.prepare("INSERT INTO session (id, person, reporter, state, since, started, body_json) VALUES ('s1', ?, 'r1', 'working', 0, 0, '{}')")
      .run(person)
    db.prepare("INSERT INTO invitation (token, kind, person, expires) VALUES (?, 'reset', ?, 0)").run(person, person)
  }
  db.prepare("INSERT INTO invitation (token, kind, email, expires) VALUES ('new', 'invite', 'new@example.com', 0)").run()
  db.prepare('DELETE FROM person WHERE id = ?').run(ana)
  for (const table of ['identity', 'signin', 'api_key', 'member', 'reporter', 'session']) {
    expect(db.prepare(`SELECT person FROM ${table}`).all().map(r => r.person), table).toEqual([marko])
  }
  expect(db.prepare('SELECT token FROM invitation ORDER BY person').all().map(r => r.token)).toEqual(['new', marko])
})

test('an invite needs an address and a reset needs a person', () => {
  const db = memoryDb()
  const insert = db.prepare('INSERT INTO invitation (token, kind, email, person, expires) VALUES (?, ?, ?, ?, 0)')
  expect(() => insert.run('a', 'invite', null, addPerson(db))).toThrow('CHECK constraint failed')
  expect(() => insert.run('b', 'reset', 'ana@example.com', null)).toThrow('CHECK constraint failed')
  expect(count(db, 'invitation')).toBe(0)
})

test('tx keeps what the work did and returns its result', () => {
  const db = memoryDb()
  expect(tx(db, () => addPerson(db))).toEqual(expect.any(String))
  expect(count(db, 'person')).toBe(1)
  expect(db.isTransaction).toBe(false)
})

test('tx rolls back on a throw', () => {
  const db = memoryDb()
  expect(() => tx(db, () => {
    addPerson(db)
    throw new Error('stop')
  })).toThrow('stop')
  expect(count(db, 'person')).toBe(0)
  expect(db.isTransaction).toBe(false)
})

test.each([['tx', tx], ['dryRun', dryRun]])('%s refuses async work and keeps nothing of it', (name, run) => {
  const db = memoryDb()
  expect(() => run(db, async () => {
    addPerson(db)
    throw new Error('later') // must not surface as an unhandled rejection
  })).toThrow(`${name}: the work must not be async`)
  expect(count(db, 'person')).toBe(0)
  expect(db.isTransaction).toBe(false)
})

test('dryRun returns what the work found, and keeps nothing of it', () => {
  const db = memoryDb()
  addPerson(db, 'Ana')
  const before = everyRow(db)
  expect(dryRun(db, () => {
    addPerson(db, 'Marko')
    db.prepare("UPDATE person SET name = 'Another'").run()
    return count(db, 'person')
  })).toBe(2)
  expect(everyRow(db)).toEqual(before)
  expect(db.isTransaction).toBe(false)
})

test('dryRun rolls back on a throw, and throws it on', () => {
  const db = memoryDb()
  expect(() => dryRun(db, () => {
    addPerson(db)
    throw new Error('stop')
  })).toThrow('stop')
  expect(count(db, 'person')).toBe(0)
  expect(db.isTransaction).toBe(false)
})
