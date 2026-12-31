// Tries the reports and clicks in every order, and checks after each step that nobody is in a project
// who must not be. What must never happen is said here a second time, from the steps alone.
import type { SQLInputValue } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { expect, test } from 'vitest'
import { maySeeEach } from '../../server/access.ts'
import type { Db } from '../../server/db.ts'
import { HttpError } from '../../server/errors.ts'
import { setAdmin } from '../../server/people.ts'
import { changeProject, forgetProject, type Outcome, resolveProject, setStatus } from '../../server/projects.ts'
import { hashToken } from '../../server/secrets.ts'
import { addPerson, memoryDb } from '../helpers.ts'

const P = 'LAMP'
const WHO = ['Ana', 'Marko', 'Eve', 'Admin'] as const
type Name = typeof WHO[number]
const KEYS = ['K1', 'K2', 'made-up']

// The plain statement. A world is what happened so far, as somebody who watched would tell it.
type Someone = {
  there: boolean // reported the project or was let in, since it was made or forgotten
  reported: string[] // every key, since then
  last: string | null // the key of their last report
  had: string | null // the project's key, when their last report had it
  word: boolean // their last report said that joining needs the admin
  letIn: boolean // by an admin who is somebody else
  removed: boolean
  admin: boolean // of the server
}
type World = { key: string | null; approval: 'undecided' | 'admin' | 'off'; people: Record<Name, Someone> }

const NOBODY = { there: false, reported: [], last: null, had: null, word: false, letIn: false, removed: false }
const everybody = <T>(one: (name: Name) => T) =>
  Object.fromEntries(WHO.map(name => [name, one(name)])) as Record<Name, T>

// Who has no server admin's role, and was let in by no admin, is in only while no approval is needed,
// and only with the key that is the project's now. Who was removed is never in.
function mustBeOut(world: World, name: Name): boolean {
  const one = world.people[name]
  if (!one.there || one.removed) return true
  if (one.admin || one.letIn) return false
  return world.approval === 'admin' || world.key === null || !one.reported.includes(world.key)
}

// As soon as anybody who is not removed, and is in or has the project's key, says the word while the
// approval is undecided, joining needs the admin.
function listen(world: World): void {
  const present = Object.values(world.people).filter(one => one.there && !one.removed)
  for (const one of present) if (one.last === world.key) one.had = world.key
  const heard = present.some(one =>
    one.word && (one.letIn || one.admin || (world.key !== null && one.had === world.key)))
  if (world.approval === 'undecided' && heard) world.approval = 'admin'
}

// One thing that somebody does: to the server, and to the world.
type Ids = Record<Name, string>
type Step = {
  name: string
  act: (db: Db, ids: Ids) => void
  change?: Change // the same, where it is an admin's click on the project, which can be tried first
  tell: (world: World) => void
}
type Change = (db: Db, ids: Ids, trial: boolean) => Outcome
const click = (name: string, change: Change, tell: Step['tell']): Step =>
  ({ name, change, act: (db, ids) => { change(db, ids, false) }, tell })

function report(name: Name, key: string, word: boolean): Step {
  return {
    name: `${name} reports ${key}${word ? ' with the word' : ''}`,
    act: (db, ids) => {
      resolveProject(db, ids[name], { id: P, name: 'Lantern', key, ...(word && { approval: 'admin' }) }, 0)
    },
    tell: ({ people }) => {
      const one = people[name]
      Object.assign(one, { there: true, last: key, word, reported: [...new Set([...one.reported, key])].sort() })
    },
  }
}

const letIn = (one: Someone, byAnother: boolean) =>
  Object.assign(one, { there: true, removed: false, letIn: one.letIn || byAnother })

function clicksOn(name: Name, by: Name = 'Admin'): Step[] {
  const who = by === name ? 'themselves' : name
  return [
    click(`${by} accepts the key of ${who}`,
      (db, ids, trial) => changeProject(db, P, { acceptKeyOf: ids[name] }, ids[by], trial),
      (world) => {
        const one = world.people[name]
        if (world.key !== one.last && world.approval === 'off') world.approval = 'undecided'
        world.key = one.last
        letIn(one, by !== name)
      }),
    click(`${by} lets ${who} in`,
      (db, ids, trial) => setStatus(db, P, ids[name], 'member', { by: ids[by], keepKey: true, trial }),
      ({ people }) => letIn(people[name], by !== name)),
    click(`${by} removes ${who}`,
      (db, ids, trial) => setStatus(db, P, ids[name], 'removed', { by: ids[by], trial }),
      ({ people }) => Object.assign(people[name], { removed: true, letIn: false, had: null })),
  ]
}

const role = (admin: boolean): Step => ({
  name: `Marko ${admin ? 'gets' : 'loses'} the role of admin`,
  act: (db, ids) => setAdmin(db, ids.Marko, admin),
  tell: ({ people }) => { people.Marko.admin = admin },
})

const STEPS: Step[] = [
  ...WHO.flatMap(name => KEYS.flatMap(key => [false, true].map(word => report(name, key, word)))),
  ...WHO.flatMap(name => clicksOn(name)),
  ...clicksOn('Marko', 'Marko').filter(step => !step.name.includes('removes'))
    .map(({ name, change, tell }) => click(name, (db, ids, trial) => {
      mustBeAdmin(db, ids.Marko)
      return change!(db, ids, trial)
    }, tell)),
  role(true), role(false),
  click('Admin asks for the approval',
    (db, ids, trial) => changeProject(db, P, { approval: 'admin' }, ids.Admin, trial),
    (world) => { world.approval = 'admin' }),
  click('Admin asks for the approval and names Ana',
    (db, ids, trial) => changeProject(db, P, { approval: 'admin', letIn: [ids.Ana] }, ids.Admin, trial),
    (world) => { world.approval = 'admin'; world.people.Ana.letIn = true }),
  click('Admin switches the approval off',
    (db, ids, trial) => changeProject(db, P, { approval: null }, ids.Admin, trial),
    (world) => { world.approval = 'off' }),
  click('Admin forgets the project', (db, _, trial) => forgetProject(db, P, trial), (world) => {
    world.key = null
    world.approval = 'admin'
    world.people = everybody((name) => {
      const { removed, admin } = world.people[name]
      return { ...NOBODY, there: removed, removed, admin }
    })
  }),
]

// The routes see to it that only an admin clicks. Here nobody else does.
function mustBeAdmin(db: Db, id: string): void {
  if (!db.prepare('SELECT 1 FROM person WHERE id = ? AND admin = 1').get(id)) throw new HttpError(403, 'no admin')
}

const EMPTY: World = {
  key: null, approval: 'undecided', people: everybody(name => ({ ...NOBODY, admin: name === 'Admin' })),
}

// The world after a step that the server did not refuse.
function told(before: World, step: Step, isNew: boolean): World {
  const world = { ...before, people: everybody(name => ({ ...before.people[name] })) }
  step.tell(world)
  if (isNew) { // the first report brings the key and the approval
    const first = Object.values(world.people).find(one => one.there)
    if (first) Object.assign(world, { key: first.last, approval: first.word ? 'admin' : 'undecided' })
  }
  listen(world)
  return world
}

// A database whose steps can be undone. A transaction inside is a savepoint, since they do not nest,
// and a statement is prepared once, which is most of the time that a step takes.
function undoable() {
  const db = memoryDb()
  const ids: Ids = everybody(name => addPerson(db, name))
  db.prepare('UPDATE person SET admin = 1 WHERE id = ?').run(ids.Admin)
  const exec = db.exec.bind(db)
  const nested: Record<string, string> = {
    'BEGIN IMMEDIATE': 'SAVEPOINT inner', COMMIT: 'RELEASE inner', ROLLBACK: 'ROLLBACK TO inner; RELEASE inner',
  }
  db.exec = sql => exec(nested[sql] ?? sql)
  const prepare = db.prepare.bind(db)
  const statements = new Map<string, ReturnType<Db['prepare']>>()
  db.prepare = (sql) => {
    if (!statements.has(sql)) statements.set(sql, prepare(sql))
    return statements.get(sql)!
  }
  exec('BEGIN')

  type Row = Record<string, SQLInputValue>
  const read = () => ({
    project: db.prepare('SELECT * FROM project').all() as Row[],
    member: db.prepare('SELECT * FROM member ORDER BY person').all() as Row[],
    admin: db.prepare('SELECT admin FROM person WHERE id = ?').get(ids.Marko)!.admin as number,
  })
  const write = (state: ReturnType<typeof read>) => {
    db.prepare('DELETE FROM project').run() // the rows of its people go with it
    for (const table of ['project', 'member'] as const) {
      for (const row of state[table]) {
        const columns = Object.keys(row)
        db.prepare(`INSERT INTO ${table} (${columns}) VALUES (${columns.map(() => '?')})`).run(...Object.values(row))
      }
    }
    db.prepare('UPDATE person SET admin = ? WHERE id = ?').run(state.admin, ids.Marko)
  }
  // Does the step. False where the server refuses it.
  const does = ({ act }: Pick<Step, 'act'>) => {
    try {
      act(db, ids)
      return true
    } catch (error) {
      if (error instanceof HttpError) return false
      throw error
    }
  }
  return { db, ids, read, write, does }
}

// Everybody has a session in the project. Returns who sees whose and must not, and counts what is seen.
let seen = 0
function wrongs(db: Db, ids: Ids, world: World): string[] {
  const sessions = WHO.map(name => ({ person: ids[name], project: P }))
  const out = everybody(name => mustBeOut(world, name))
  return WHO.flatMap(viewer => maySeeEach(db, ids[viewer], sessions).flatMap((sight, i) => {
    const owner = WHO[i]!
    if (viewer === owner) return sight === 'all' ? [] : [`${viewer} does not see their own`]
    if (sight === 'none') return []
    seen++
    const forbidden = out[owner] || (out[viewer] && !world.people[viewer].admin)
    return forbidden || sight === 'all' ? [`${viewer} sees ${sight} of ${owner}`] : []
  }))
}

// Two orders that come to the same facts and the same world go on alike, so one of them does. So do
// two that differ only in which key is which: each key is called after its first place in the text.
const NAMES_OF_KEYS = new Map(KEYS.flatMap(key => [[key, key], [hashToken(key), key]]))
const ANY_KEY = new RegExp([...NAMES_OF_KEYS.keys()].join('|'), 'g')
function sameAs(state: unknown, world: World): string {
  const text = JSON.stringify([state, world], (name, value) => name === 'named' ? undefined : value)
  const places = new Map<string, string>()
  return text.replace(ANY_KEY, (found) => {
    const key = NAMES_OF_KEYS.get(found)!
    if (!places.has(key)) places.set(key, `key ${places.size}`)
    return places.get(key)!
  })
}

test('in every order of up to four steps, nobody is in who must not be', () => {
  const { db, ids, read, write, does } = undoable()
  const found: string[] = []
  let layer = [{ state: read(), world: EMPTY, path: [] as string[] }]
  const known = new Set<string>()
  for (let length = 1; length <= 4; length++) {
    const next: typeof layer = []
    for (const { state, world: before, path } of layer) {
      write(state)
      for (const step of STEPS) {
        db.exec('SAVEPOINT step')
        if (does(step)) {
          const world = told(before, step, state.project.length === 0)
          const after = read()
          const same = sameAs(after, world)
          if (!known.has(same)) {
            known.add(same)
            const steps = [...path, step.name]
            const wrong = wrongs(db, ids, world)
            if (wrong.length) found.push(`${steps.join(', ')}: ${wrong.join(', ')}`)
            else next.push({ state: after, world, path: steps })
          }
        }
        db.exec('ROLLBACK TO step; RELEASE step')
      }
    }
    layer = next
  }
  expect(found.slice(0, 10)).toEqual([])
  expect(seen).toBeGreaterThan(10_000) // so there was something to be seen
}, 60_000)

// What changed between two states, read from the tables and not by the code that answers a trial.
function difference(before: Standing, after: Standing): Outcome {
  return {
    approval: { before: before.approval, after: after.approval },
    key: before.key === after.key ? 'same' : 'new',
    changes: [...WHO].sort().flatMap((name) => {
      const { id, admin, status: was } = before.people[name]
      const is = after.people[name].status
      return was === is ? [] : [{ id, name, before: was, after: is, stillSees: is === 'removed' && admin }]
    }),
  }
}
type Approval = Outcome['approval']['before']
type Standing = {
  approval: Approval; key: string | null
  people: Record<Name, { id: string; admin: boolean; status: Outcome['changes'][number]['before'] }>
}
function standing(db: Db, ids: Ids): Standing {
  const { approval, key_hash } = db.prepare('SELECT approval, key_hash FROM project').get()!
  const people = db.prepare(`SELECT person.id, person.admin, m.status FROM person
    LEFT JOIN membership m ON m.person = person.id`).all()
  return {
    approval: approval as Approval, key: key_hash as string | null,
    people: everybody((name) => {
      const { id, admin, status } = people.find(one => one.id === ids[name])!
      return { id, admin: admin === 1, status } as Standing['people'][Name]
    }),
  }
}

test('in every order of up to three steps, a trial changes nothing and says exactly what the change then does', () => {
  const { db, ids, read, write, does } = undoable()
  const found: string[] = []
  let compared = 0
  let layer = [{ state: read(), path: [] as string[] }]
  const known = new Set<string>()
  for (let length = 1; length <= 3; length++) {
    const next: typeof layer = []
    for (const { state, path } of layer) {
      write(state)
      for (const step of STEPS) {
        db.exec('SAVEPOINT step')
        const { change } = step
        let said: Outcome | undefined
        const before = state.project.length > 0 ? standing(db, ids) : undefined
        if (change) does({ act: () => { said = change(db, ids, true) } })
        const same = isDeepStrictEqual(read(), state)
        const done = does(step)
        const after = read()
        if (change) {
          compared++
          const right = done ? isDeepStrictEqual(said, difference(before!, standing(db, ids))) : said === undefined
          if (!same || !right) found.push(`${[...path, step.name].join(', ')}: ${JSON.stringify(said)}`)
        }
        const text = sameAs(after, EMPTY)
        if (done && !known.has(text)) {
          known.add(text)
          next.push({ state: after, path: [...path, step.name] })
        }
        db.exec('ROLLBACK TO step; RELEASE step')
      }
    }
    layer = next
  }
  expect(found.slice(0, 10)).toEqual([])
  expect(compared).toBeGreaterThan(1000)
}, 60_000)

// The same orders each time.
function* numbers(seed: number) {
  for (let n = seed; ;) yield (n = n * 48_271 % (2 ** 31 - 1)) / (2 ** 31 - 1)
}

test('in a fixed sample of orders of twelve steps, nobody is in who must not be', () => {
  const { db, ids, read, does } = undoable()
  const next = numbers(8)
  const found: string[] = []
  for (let n = 0; n < 700; n++) {
    db.exec('SAVEPOINT walk')
    let world = EMPTY
    const path: string[] = []
    while (path.length < 12) {
      const step = STEPS[Math.floor(next.next().value! * STEPS.length)]!
      const isNew = read().project.length === 0
      if (!does(step)) continue
      world = told(world, step, isNew)
      path.push(step.name)
      const wrong = wrongs(db, ids, world)
      if (wrong.length) {
        found.push(`${path.join(', ')}: ${wrong.join(', ')}`)
        break
      }
    }
    db.exec('ROLLBACK TO walk; RELEASE walk')
  }
  expect(found.slice(0, 10)).toEqual([])
}, 60_000)
