import { describe, expect, test } from 'vitest'
import { mayManage, maySee, maySeeEach, visibleProjects } from '../../server/access.ts'
import type { Db } from '../../server/db.ts'
import { resolveProject } from '../../server/projects.ts'
import { addPerson, memoryDb } from '../helpers.ts'

const P = '3f2b8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b10'
const X = 'addr:0123abc'

const join = (db: Db, person: string, id: string, key = 'wbp_right') =>
  resolveProject(db, person, { id, name: 'Orchard', key }, 0)

// How somebody stands to the project: in by its key or by an admin, waiting with another key,
// removed, or without a row. Its first report brings the right key.
const STANDS = ['key', 'let-in', 'waiting', 'removed', 'stranger'] as const

// A project with two people of each kind, and the same for admins. Everybody has the address X as
// well, and the first one has a second project.
function setUp() {
  const db = memoryDb()
  const people: Record<string, string> = {}
  for (const role of ['', 'admin-']) {
    for (const stands of STANDS) {
      for (const n of [1, 2]) {
        const name = `${role}${stands}${n}`
        const id = people[name] = addPerson(db, name)
        if (role) db.prepare('UPDATE person SET admin = 1 WHERE id = ?').run(id)
        join(db, id, X)
        if (stands === 'stranger') continue
        join(db, id, P, stands === 'key' || stands === 'removed' ? 'wbp_right' : 'wbp_other')
        db.prepare('UPDATE member SET let_in = ?, removed = ? WHERE person = ?')
          .run(Number(stands === 'let-in'), Number(stands === 'removed'), id)
      }
    }
  }
  join(db, people.key1!, 'LAMP')
  return { db, people }
}

describe('maySee', () => {
  const { db, people } = setUp()
  const names = Object.keys(people)
  const see = (viewer: string, owner: string, project: string | null) =>
    maySee(db, people[viewer] ?? viewer, { person: people[owner]!, project })

  test('gives all of one\'s own sessions, whatever they belong to', () => {
    for (const name of names)
      for (const project of [P, X, 'LAMP', 'unknown', null]) expect(see(name, name, project), name).toBe('all')
  })

  // Who sees the work of others, and whose work is seen. An admin who waits like others is in.
  const sees = /^(key|let-in|admin-)/
  const seen = /^(key|let-in|admin-(key|let-in|waiting))/
  test.each(names)('of a project gives %s the work of its members only, and only as a member or an admin', (viewer) => {
    for (const owner of names.filter(name => name !== viewer))
      expect(see(viewer, owner, P), owner).toBe(sees.test(viewer) && seen.test(owner) ? 'work' : 'none')
  })

  test.each([null, X, 'unknown', ''])('gives nobody another\'s session in the project %j', (project) => {
    for (const viewer of names)
      for (const owner of names.filter(name => name !== viewer)) expect(see(viewer, owner, project)).toBe('none')
  })

  test('looks at the project of the session, not at another that both know', () => {
    expect(see('key2', 'key1', 'LAMP')).toBe('none')
    expect(see('key1', 'key2', 'LAMP')).toBe('none') // the owner is not in it
    expect(see('admin-stranger1', 'key1', 'LAMP')).toBe('work')
  })

  test('gives nothing to who is not there', () => {
    for (const owner of names) for (const project of [P, X, null]) expect(see('nobody', owner, project)).toBe('none')
  })

  test('says the same of many sessions at once, each in its place', () => {
    const sessions = [null, X, 'unknown', P, 'LAMP', P].flatMap(project =>
      names.map(name => ({ person: people[name]!, project })))
    for (const viewer of [...names, 'nobody']) {
      const id = people[viewer] ?? viewer
      expect(maySeeEach(db, id, sessions), viewer).toEqual(sessions.map(session => maySee(db, id, session)))
    }
    expect(maySeeEach(db, people.key1!, [])).toEqual([])
  })

  test('asks the database once for however many sessions', () => {
    const { db, people } = setUp()
    const prepare = db.prepare.bind(db)
    let asked = 0
    db.prepare = (sql) => { asked++; return prepare(sql) }
    const sessions = Array.from({ length: 200 }, (_, i) => ({ person: Object.values(people)[i % 20]!, project: P }))
    maySeeEach(db, people.key1!, sessions)
    expect(asked).toBe(1)
  })
})

test('visibleProjects are those where one is a member, and for an admin all with an identity', () => {
  const { db, people } = setUp()
  const of = (name: string) => [...visibleProjects(db, people[name] ?? name)].sort()
  expect(of('key1')).toEqual([P, 'LAMP'])
  for (const name of ['key2', 'let-in1']) expect(of(name), name).toEqual([P])
  for (const name of ['waiting1', 'removed1', 'stranger1', 'nobody']) expect(of(name), name).toEqual([])
  for (const stands of STANDS) expect(of(`admin-${stands}1`), stands).toEqual([P, 'LAMP'])
})

test('mayManage is for admins, whatever they are in a project', () => {
  const { db, people } = setUp()
  for (const [name, id] of Object.entries(people)) expect(mayManage(db, id), name).toBe(name.startsWith('admin-'))
  expect(mayManage(db, 'nobody')).toBe(false)
})
