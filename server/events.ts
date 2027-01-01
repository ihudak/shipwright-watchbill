// Tells the open pages that something changed, never what: each one then asks for its wall again.
import type { Writable } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import { whoSeesEach } from './access.ts'
import type { Db } from './db.ts'
import { cleanUp, expired, noteAlive, noteStart, turnedSilent } from './wall.ts'

const MOST_LINES = 10 // of one person, one for each browser tab
const BETWEEN = 1000 // at most one event in this time for each line
const BEAT = 25_000 // an event: nothing on the way takes the line for dead, and the page knows that it lives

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
        person, signin, stream, again: false, beat: setInterval(() => write(line, 'event: beat\ndata: \n\n'), BEAT).unref(),
      }
      const all = lines.get(person) ?? []
      lines.set(person, all)
      all.push(line)
      stream.on('close', () => drop(line))
      if (all.length > MOST_LINES) {
        // Told why, so that its page asks from now on and does not push another line out in turn.
        // Kept in a constant: writing to one whose sign-in has ended takes it out of the list.
        const oldest = all[0]!
        write(oldest, 'event: full\ndata: \n\n')
        drop(oldest)
      }
      stream.write(':\n\n') // so that the browser learns at once that the line is open
    },

    tell(people: Iterable<string>): void {
      for (const person of people)
        for (const line of [...lines.get(person) ?? []])
          if (line.pause) line.again = true
          else send(line)
    },

    count: (): number => [...lines.values()].reduce((n, all) => n + all.length, 0),

    close(): void {
      closed = true
      for (const line of [...lines.values()].flat()) drop(line)
    },
  }
}

// What time alone brings: sessions that turned silent since from, when this ran last, and what has been
// kept long enough. It also notes that the server is at work.
export function everyMinute(app: FastifyInstance, from: number, now: number): void {
  const { db, events } = app
  // The clock was set back. Everybody has two minutes again, as after a start.
  if (now < from) {
    noteStart(db, now)
    app.startedAt = from = now
  }
  const { startedAt } = app
  const { sessions, reporters } = expired(db, now)
  // Who is told is read before the rows go.
  const told = whoSeesEach(db, [...turnedSilent(db, from, now, startedAt), ...sessions, ...reporters])
  cleanUp(db, now)
  noteAlive(db, startedAt, now)
  events.tell(told)
}
