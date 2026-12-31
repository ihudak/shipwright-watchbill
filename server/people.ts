// People and the settings of the server, as the database holds them.
import { randomUUID } from 'node:crypto'
import type { Db } from './db.ts'
import { HttpError } from './errors.ts'

export const VIEWS = ['grid', 'paper', 'needs-me', 'project', 'team'] as const
export type View = typeof VIEWS[number]

export type Person = {
  id: string
  email: string
  name: string | null
  picture: string | null
  gitName: string | null
  admin: boolean
  view: View
}

export const PASSWORD = { minLength: 12, maxLength: 200 }

// An address is stored and looked up in this form only, so that its case never matters.
export const normalEmail = (email: string): string => email.trim().toLowerCase()

export function emailFrom(input: string): string {
  const email = normalEmail(input)
  if (!/^[^@\s\p{Cc}]+@[^@\s\p{Cc}]+$/u.test(email)) throw new HttpError(400, 'This is not an e-mail address', 'email')
  return email
}

// A name as a person typed it, or null where nothing is left of it.
export const textOrNull = (input: string | null): string | null => input?.replace(/\p{Cc}/gu, '').trim() || null

// The name of a person, who is never shown without one.
export function nameFrom(input: string | null): string {
  const name = textOrNull(input)
  if (!name) throw new HttpError(400, 'The name is missing', 'name')
  return name
}

export function personById(db: Db, id: string): Person | null {
  const row = db.prepare('SELECT id, email, name, picture, git_name, admin, view FROM person WHERE id = ?').get(id)
  if (!row) return null
  const { git_name, admin, view, ...rest } = row
  return { ...rest, gitName: git_name, admin: admin === 1, view: view ?? 'grid' } as Person
}

// The id and the stored password of whoever has this address. password is null for one who has none.
export function passwordOf(db: Db, email: string): { id: string; password: string | null } | undefined {
  return db.prepare('SELECT id, password FROM person WHERE email = ?').get(normalEmail(email)) as
    { id: string; password: string | null } | undefined
}

export function insertPerson(
  db: Db, p: { email: string; name: string | null; admin: boolean; password: string | null }, now: number,
): string {
  const id = randomUUID()
  db.prepare('INSERT INTO person (id, email, name, admin, password, created) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, normalEmail(p.email), p.name, Number(p.admin), p.password, now)
  return id
}

export type Changes = { name?: string | null; picture?: string | null; gitName?: string | null; view?: View }

// Changes what is given and leaves the rest.
export function updatePerson(db: Db, id: string, changes: Changes): void {
  const column = { name: 'name', picture: 'picture', gitName: 'git_name', view: 'view' } as const
  for (const key of Object.keys(column) as (keyof Changes)[]) {
    const value = changes[key]
    if (value !== undefined) db.prepare(`UPDATE person SET ${column[key]} = ? WHERE id = ?`).run(value, id)
  }
}

export const hasAdmin = (db: Db): boolean => db.prepare('SELECT 1 FROM person WHERE admin = 1').get() !== undefined

// Whether this server is for a team, and not for one person only.
export const teamOn = (db: Db): boolean =>
  db.prepare("SELECT value FROM setting WHERE name = 'team'").get()?.value === '1'

export function setTeam(db: Db, team: boolean): void {
  db.prepare("INSERT OR REPLACE INTO setting (name, value) VALUES ('team', ?)").run(team ? '1' : '0')
}
