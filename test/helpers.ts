// What the tests of the server share.
import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { buildApp, type BuildOptions } from '../server/app.ts'
import { readConfig } from '../server/config.ts'
import { type Db, openDb } from '../server/db.ts'
import { createSignIn } from '../server/signin.ts'

export const memoryDb = (): Db => openDb(':memory:')

// All that the tables hold, to see whether anything of it changed.
export const everyRow = (db: Db) => Object.fromEntries(
  db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all()
    .map(({ name }) => [name, db.prepare(`SELECT rowid, * FROM ${name} ORDER BY rowid`).all()]))

export function addPerson(db: Db, name = 'Ana'): string {
  const id = randomUUID()
  db.prepare('INSERT INTO person (id, email, name, admin, created) VALUES (?, ?, ?, 0, 0)')
    .run(id, `${name.toLowerCase()}@example.com`, name)
  return id
}

// An app over its own database in memory. What it logs is in lines.
export async function startApp(o: { db?: Db; env?: Record<string, string>; now?: () => number } & Pick<BuildOptions, 'standIns' | 'pages'> = {}) {
  const db = o.db ?? memoryDb()
  const config = readConfig({ PUBLIC_URL: 'http://watchbill.example.com', ...o.env })
  const lines: string[] = []
  const app = buildApp({ db, config, now: o.now, standIns: o.standIns, pages: o.pages, log: line => lines.push(line) })
  await app.ready()
  return { app, db, config, lines }
}

export const post = (app: FastifyInstance, url: string, body?: object, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url, payload: body, headers })

// A new person who is signed in, without the cost of a password. Send `cookie` as that header.
export function signedIn(app: FastifyInstance, who: string | { name: string; admin?: boolean }) {
  const { name, admin = false } = typeof who === 'string' ? { name: who } : who
  const id = addPerson(app.db, name)
  if (admin) app.db.prepare('UPDATE person SET admin = 1 WHERE id = ?').run(id)
  return { id, cookie: `watchbill=${createSignIn(app.db, id, app.now())}` }
}
