// Tells the open pages that something changed, never what: each one then asks for its wall again.
import type { Writable } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import type { Db } from './db.ts'
import { cleanUp, expired, type Touched, turnedSilent } from './wall.ts'

const MOST_LINES = 10 // of one person, one for each browser tab
const BETWEEN = 1000 // at most one event in this time for each line
const BEAT = 25_000 // a comment line, so that nothing on the way takes a quiet line for a dead one

type Line = {
  person: string
  signin: string // the hash of the sign-in that opened it
  stream: Writable
  beat: NodeJS.Timeout
  pause?: NodeJS.Timeout // runs after an event, and holds back the next
  again: boolean // something changed during the pause
}

export type Events = ReturnType<typeof createEvents>

export function createEvents(db: Db, now: () => number) {
  const lines = new Map<string, Line[]>() // by person, the oldest first
  let closed = false

  function drop(line: Line): void {
    const all = lines.get(line.person) ?? []
    const at = all.indexOf(line)
    if (at < 0) return
    all.splice(at, 1)
    if (!all.length) lines.delete(line.person)
    clearInterval(line.beat)
    clearTimeout(line.pause)
    line.stream.end()
  }

  // A sign-in that has ended gets nothing more. That of a removed person went with them.
  const alive = (line: Line): boolean =>
    db.prepare('SELECT 1 FROM signin WHERE token = ? AND expires > ?').get(line.signin, now()) !== undefined

  function write(line: Line, text: string): void {
    if (alive(line)) line.stream.write(text)
    else drop(line)
  }

  function send(line: Line): void {
    line.again = false
    line.pause = setTimeout(() => {
      line.pause = undefined
      if (line.again) send(line)
    }, BETWEEN).unref()
    write(line, 'event: change\ndata: \n\n')
  }

  return {
    // For a person who is signed in. The stream is what goes to the browser.
    open(person: string, signin: string, stream: Writable): void {
      stream.on('error', () => {}) // the line is gone, which close says too
      if (closed) return void stream.end()
      const line: Line = {
        person, signin, stream, again: false, beat: setInterval(() => write(line, ':\n\n'), BEAT).unref(),
      }
      const all = lines.get(person) ?? []
      lines.set(person, all)
      all.push(line)
      stream.on('close', () => drop(line))
      if (all.length > MOST_LINES) drop(all[0]!)
      stream.write(':\n\n') // so that the browser learns at once that the line is open
    },

    tell(people: Iterable<string>): void {
      for (const person of people)
        for (const line of [...lines.get(person) ?? []])
          if (line.pause) line.again = true
          else send(line)
    },

    // Makes a change, and tells those who could see something of it before or can see it now. A change
    // that fails tells nobody.
    around<T>(who: () => Iterable<string>, change: () => T): T {
      const before = [...who()]
      const result = change()
      this.tell(new Set([...before, ...who()]))
      return result
    },

    count: (): number => [...lines.values()].reduce((n, all) => n + all.length, 0),

    close(): void {
      closed = true
      for (const line of [...lines.values()].flat()) drop(line)
    },
  }
}

const admins = (db: Db): string[] =>
  db.prepare('SELECT id FROM person WHERE admin = 1').all().map(row => row.id as string)

// The people whose wall can show something of these: themselves, the members of the projects, and the
// admins.
export function audience(db: Db, people: string[], projects: (string | null)[]): Set<string> {
  const members = db.prepare(`SELECT person FROM membership
    WHERE status = 'member' AND project IN (SELECT value FROM json_each(?))`).all(JSON.stringify(projects))
  return new Set([...people, ...members.map(row => row.person as string), ...admins(db)])
}

export const sessionProjects = (db: Db, person: string): string[] =>
  db.prepare('SELECT DISTINCT project FROM session WHERE person = ? AND project IS NOT NULL')
    .all(person).map(row => row.project as string)

// For a change of the person: their name, their role, or that they are here at all.
export function aboutPerson(db: Db, person: string): Set<string> {
  const theirs = db.prepare('SELECT project FROM member WHERE person = ?').all(person).map(row => row.project as string)
  return audience(db, [person], [...theirs, ...sessionProjects(db, person)])
}

// For what an admin does to a project. Whoever waits or was removed is told too: they may have been in
// a moment before.
export function aboutProject(db: Db, project: string): Set<string> {
  const rows = db.prepare('SELECT person FROM member WHERE project = ? UNION SELECT person FROM session WHERE project = ?')
    .all(project, project)
  return new Set([...rows.map(row => row.person as string), ...admins(db)])
}

const touching = (db: Db, touched: Touched[]): Set<string> => touched.length
  ? audience(db, touched.map(t => t.person), touched.map(t => t.project))
  : new Set()

// What time alone brings: sessions that turned silent since from, and what has been kept long enough.
export function everyMinute(app: FastifyInstance, from: number, now: number): void {
  const { db, events, startedAt } = app
  const { sessions, reporters } = expired(db, now)
  // Who is told is read before the rows go.
  const told = touching(db, [...turnedSilent(db, from, now, startedAt), ...sessions, ...reporters])
  cleanUp(db, now)
  events.tell(told)
}
