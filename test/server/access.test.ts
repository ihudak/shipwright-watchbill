import { describe, expect, test } from 'vitest'
import { mayManage, maySee, visibleProjects } from '../../server/access.ts'
import type { Db } from '../../server/db.ts'
import { resolveProject } from '../../server/projects.ts'
import { addPerson, memoryDb } from '../helpers.ts'

const P = '3f2b8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b10'
const X = 'addr:0123abc'
const STATUSES = ['member', 'pending', 'removed'] as const

const join = (db: Db, person: string, id: string, key = 'wbp_right') =>
  resolveProject(db, person, { id, name: 'Orchard', key }, 0)

// A project with two people of each status and one without any, and the same for admins. Everybody
// has the address X as well, and the first member has a second project.
function setUp() {
  const db = memoryDb()
  const people: Record<string, string> = {}
  for (const role of ['', 'admin-']) {
    for (const status of [...STATUSES, 'stranger'] as const) {
      for (const n of [1, 2]) {
        const name = `${role}${status}${n}`
        const id = people[name] = addPerson(db, name)
        if (role) db.prepare('UPDATE person SET admin = 1 WHERE id = ?').run(id)
        join(db, id, X)
        if (status === 'stranger') continue
        join(db, id, P)
        db.prepare('UPDATE member SET status = ? WHERE person = ?').run(status, id)
      }
    }
  }
  join(db, people.member1!, 'LAMP')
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

  // Who sees the work of others, and whose work is seen.
  const sees = /^(member|admin-)/
  const seen = /^(admin-)?member/
  test.each(names)('of a project gives %s the work of its members only, and only as a member or an admin', (viewer) => {
    for (const owner of names.filter(name => name !== viewer))
      expect(see(viewer, owner, P), owner).toBe(sees.test(viewer) && seen.test(owner) ? 'work' : 'none')
  })

  test.each([null, X, 'unknown', ''])('gives nobody another\'s session in the project %j', (project) => {
    for (const viewer of names)
      for (const owner of names.filter(name => name !== viewer)) expect(see(viewer, owner, project)).toBe('none')
  })

  test('looks at the project of the session, not at another that both know', () => {
    expect(see('member2', 'member1', 'LAMP')).toBe('none')
    expect(see('member1', 'member2', 'LAMP')).toBe('none') // the owner is not in it
    expect(see('admin-stranger1', 'member1', 'LAMP')).toBe('work')
  })

  test('gives nothing to who is not there', () => {
    for (const owner of names) for (const project of [P, X, null]) expect(see('nobody', owner, project)).toBe('none')
  })
})

test('visibleProjects are those where one is a member, and for an admin all with an identity', () => {
  const { db, people } = setUp()
  const of = (name: string) => [...visibleProjects(db, people[name] ?? name)].sort()
  expect(of('member1')).toEqual([P, 'LAMP'])
  expect(of('member2')).toEqual([P])
  for (const name of ['pending1', 'removed1', 'stranger1', 'nobody']) expect(of(name), name).toEqual([])
  for (const status of [...STATUSES, 'stranger']) expect(of(`admin-${status}1`), status).toEqual([P, 'LAMP'])
})

test('mayManage is for admins, whatever they are in a project', () => {
  const { db, people } = setUp()
  for (const [name, id] of Object.entries(people)) expect(mayManage(db, id), name).toBe(name.startsWith('admin-'))
  expect(mayManage(db, 'nobody')).toBe(false)
})
