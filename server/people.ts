// People, the links that invite them or reset a password, and the settings of the server.
import { randomUUID } from 'node:crypto'
import type { Config } from './config.ts'
import { DAY, type Db, keepSetting, setting, tx } from './db.ts'
import { HttpError } from './errors.ts'
import { heedNewAdmin } from './projects.ts'
import { hashPassword, hashToken, newToken } from './secrets.ts'

export const VIEWS = ['grid', 'paper', 'needs-me', 'project', 'team'] as const
export type View = typeof VIEWS[number]
// The list beside the wall: where to go next, or whose context is the fullest.
export const LISTS = ['next', 'context'] as const
export type List = typeof LISTS[number]

export type Person = {
  id: string
  email: string
  name: string | null
  picture: string | null
  gitName: string | null
  admin: boolean
  view: View
  list: List
  compactBelow: number | null // they are warned where Claude compacts a session of theirs below it
}

export const PASSWORD = { minLength: 12, maxLength: 200 }

// An address is stored and looked up in this form only, so that its case never matters.
export const normalEmail = (email: string): string => email.trim().toLowerCase()

export function emailFrom(input: string): string {
  const email = normalEmail(input)
  if (!/^[^@\s\p{Cc}]+@[^@\s\p{Cc}]+$/u.test(email)) throw new HttpError(400, 'This is not an e-mail address', 'email')
  return email
}

// What no text keeps: control characters, and the marks that turn the direction of what follows them,
// which could make one text read as another.
export const UNSHOWN = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu

// A name as a person typed it, or null where nothing is left of it.
export const textOrNull = (input: string | null): string | null => input?.replace(UNSHOWN, '').trim() || null

// The name of a person, who is never shown without one.
export function nameFrom(input: string | null): string {
  const name = textOrNull(input)
  if (!name) throw new HttpError(400, 'The name is missing', 'name')
  return name
}

export function personById(db: Db, id: string): Person | null {
  const row = db.prepare('SELECT id, email, name, picture, git_name, admin, view, list, compact_below FROM person WHERE id = ?')
    .get(id)
  if (!row) return null
  const { git_name, admin, view, list, compact_below, ...rest } = row
  return {
    ...rest, gitName: git_name, admin: admin === 1, view: view ?? 'grid', list: list ?? 'next', compactBelow: compact_below,
  } as Person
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

export type Changes = Partial<Pick<Person, 'name' | 'picture' | 'gitName' | 'view' | 'list' | 'compactBelow'>>

// Changes what is given and leaves the rest.
export function updatePerson(db: Db, id: string, changes: Changes): void {
  const column = {
    name: 'name', picture: 'picture', gitName: 'git_name', view: 'view', list: 'list', compactBelow: 'compact_below',
  } as const
  for (const key of Object.keys(column) as (keyof Changes)[]) {
    const value = changes[key]
    if (value !== undefined) db.prepare(`UPDATE person SET ${column[key]} = ? WHERE id = ?`).run(value, id)
  }
}

export const hasAdmin = (db: Db): boolean => db.prepare('SELECT 1 FROM person WHERE admin = 1').get() !== undefined

// Whether this server is for a team, and not for one person only.
export const teamOn = (db: Db): boolean => setting(db, 'team') === '1'
export const setTeam = (db: Db, team: boolean): void => keepSetting(db, 'team', Number(team))

const GREY_DAYS = 3

// How many days a machine or session that is silent stays in sight.
export const greyDays = (db: Db): number => Number(setting(db, 'greyDays') ?? GREY_DAYS)
export const setGreyDays = (db: Db, days: number): void => keepSetting(db, 'greyDays', days)

// Reads the ways a person can sign in: a password, and the issuers of their accounts. The statements
// are prepared once, for however many people are asked about.
function waysReader(db: Db): (id: string) => string[] {
  const password = db.prepare('SELECT 1 FROM person WHERE id = ? AND password IS NOT NULL')
  const issuers = db.prepare('SELECT DISTINCT issuer FROM identity WHERE person = ? ORDER BY issuer')
  return id => [...(password.get(id) ? ['password'] : []), ...issuers.all(id).map(row => row.issuer as string)]
}

export const waysOf = (db: Db, id: string): string[] => waysReader(db)(id)

export type ListedPerson = Pick<Person, 'id' | 'email' | 'name' | 'picture' | 'admin'> & { created: string; ways: string[] }

// Everybody, with the ways each one can sign in.
export function listPeople(db: Db): ListedPerson[] {
  const ways = waysReader(db)
  return db.prepare('SELECT id, email, name, picture, admin, created FROM person ORDER BY created, rowid')
    .all().map(({ admin, created, ...person }) => ({
      ...person,
      admin: admin === 1,
      created: new Date(created as number).toISOString(),
      ways: ways(person.id as string),
    }) as ListedPerson)
}

const NOT_THERE = 'This person is not there'

function existing(db: Db, id: string): Person {
  const person = personById(db, id)
  if (!person) throw new HttpError(404, NOT_THERE)
  return person
}

// A link lets its bearer in, and whoever made one in an admin's name may have kept it. So the unused ones
// end when their maker stops being an admin, and when their password is reset. Those of a removed person
// go by the table's cascade.
const endLinksOf = (db: Db, creator: string): void => {
  db.prepare('DELETE FROM invitation WHERE creator = ? AND used IS NULL').run(creator)
}

// There is always an admin: the last one stays, and stays an admin.
function keepAnAdmin(db: Db, person: Person): void {
  if (person.admin && db.prepare('SELECT count(*) AS n FROM person WHERE admin = 1').get()!.n === 1)
    throw new HttpError(409, 'This is the last admin. Make somebody else an admin first')
}

export function setAdmin(db: Db, id: string, admin: boolean): void {
  tx(db, () => {
    const person = existing(db, id)
    if (!admin) keepAnAdmin(db, person)
    if (person.admin && !admin) endLinksOf(db, id)
    db.prepare('UPDATE person SET admin = ? WHERE id = ?').run(Number(admin), id)
    if (admin) heedNewAdmin(db, id)
  })
}

// What belongs to the person goes with them.
export function removePerson(db: Db, id: string): void {
  tx(db, () => {
    keepAnAdmin(db, existing(db, id))
    db.prepare('DELETE FROM person WHERE id = ?').run(id)
  })
}

// A link invites a new person, or lets one set a new password. It works once, until it is too old.
const INVITE_LASTS = 7 * DAY
const RESET_LASTS = DAY

// For a clock that was set back: no link lasts longer than one that is made now.
export function shortenLinks(db: Db, now: number): void {
  const shorten = db.prepare('UPDATE invitation SET expires = :end WHERE kind = :kind AND expires > :end')
  shorten.run({ kind: 'invite', end: now + INVITE_LASTS })
  shorten.run({ kind: 'reset', end: now + RESET_LASTS })
}

export type Link =
  | { kind: 'invite'; email: string; name: string | null; person: null }
  | { kind: 'reset'; email: string; name: string | null; person: string }

// The link that is passed on by hand: the server sends no mail.
export const linkFor = (config: Config, token: string): string => `${config.PUBLIC_URL}/invitation/${token}`

const ONE_PERSON = 'This server is for one person'

const refuseOnePerson = (db: Db): void => {
  if (!teamOn(db)) throw new HttpError(409, ONE_PERSON)
}

const refuseKnown = (db: Db, email: string): void => {
  if (passwordOf(db, email)) throw new HttpError(409, 'There is a person with this address already', 'email')
}

// Returns the token of the link. An open invitation to the same address is replaced.
export function createInvitation(
  db: Db, to: { email: string; name: string | null }, creator: string, now: number,
): string {
  const token = newToken('')
  tx(db, () => {
    refuseOnePerson(db)
    refuseKnown(db, to.email)
    db.prepare("DELETE FROM invitation WHERE kind = 'invite' AND email = ? AND used IS NULL").run(to.email)
    db.prepare("INSERT INTO invitation (token, kind, email, name, creator, expires) VALUES (?, 'invite', ?, ?, ?, ?)")
      .run(hashToken(token), to.email, to.name, creator, now + INVITE_LASTS)
  })
  return token
}

// Returns the token of a link that sets this person's password. Their older reset links end, so that
// only one ever works. creator is the admin who asks, or null for the command line.
export function createReset(db: Db, person: string, creator: string | null, now: number): string {
  const token = newToken('')
  tx(db, () => {
    existing(db, person)
    db.prepare("DELETE FROM invitation WHERE kind = 'reset' AND person = ? AND used IS NULL").run(person)
    db.prepare("INSERT INTO invitation (token, kind, person, creator, expires) VALUES (?, 'reset', ?, ?, ?)")
      .run(hashToken(token), person, creator, now + RESET_LASTS)
  })
  return token
}

// Whether there is a link that still sets this person's password.
export const hasOpenReset = (db: Db, person: string, now: number): boolean =>
  db.prepare("SELECT 1 FROM invitation WHERE kind = 'reset' AND person = ? AND used IS NULL AND expires > ?")
    .get(person, now) !== undefined

export type OpenInvitation = { id: string; email: string; name: string | null; expires: string }

// The invitations that can still be accepted. The id is the hash of the link's token.
export function openInvitations(db: Db, now: number): OpenInvitation[] {
  return db.prepare(`SELECT token AS id, email, name, expires FROM invitation
    WHERE kind = 'invite' AND used IS NULL AND expires > ? ORDER BY expires, rowid`)
    .all(now).map(({ expires, ...invitation }) => ({
      ...invitation, expires: new Date(expires as number).toISOString(),
    }) as OpenInvitation)
}

export function removeInvitation(db: Db, id: string): void {
  const { changes } = db.prepare("DELETE FROM invitation WHERE token = ? AND kind = 'invite'").run(id)
  if (!changes) throw new HttpError(404, 'This invitation is not there')
}

// What a link is for. One that is unknown, used or too old is answered alike, so nobody learns which.
export function openLink(db: Db, token: string, now: number): Link {
  // A reset has no address and name of its own: they are its person's.
  const link = db.prepare(`SELECT i.kind, i.person, coalesce(p.email, i.email) AS email,
    coalesce(p.name, i.name) AS name
    FROM invitation i LEFT JOIN person p ON p.id = i.person
    WHERE i.token = ? AND i.used IS NULL AND i.expires > ?`).get(hashToken(token), now) as Link | undefined
  if (!link) throw new HttpError(410, 'This link does not work any more. Ask for a new one')
  if (link.kind === 'invite') refuseOnePerson(db)
  return link
}

export type By = { password: string } | { issuer: string; subject: string; email: string }

// Makes the person of an invitation, or sets the password of a reset's person, ends their sign-ins and
// the links they made, and removes their added accounts, so that nobody who had got in as this person
// gets back in. The caller signs the person in. name counts for an invitation only, revokeKeys for a
// reset only: it revokes the person's API keys too.
export async function acceptInvitation(
  db: Db, token: string, by: By, name: string | undefined, now: number, revokeKeys?: boolean,
): Promise<Person> {
  // What can be refused is refused first, before the cost of a hash.
  const check = () => {
    const link = openLink(db, token, now)
    if (!('password' in by)) {
      if (link.kind === 'reset') throw new HttpError(400, 'This link takes a new password')
      if (normalEmail(by.email) !== link.email) throw new HttpError(403, `This invitation is for ${link.email}`)
    }
    if (link.kind === 'reset') return link
    if (revokeKeys !== undefined) throw new HttpError(400, 'Only a reset link can revoke keys', 'revokeKeys')
    refuseKnown(db, link.email)
    // The name the person typed, or else the one the admin gave.
    return { ...link, name: nameFrom(textOrNull(name ?? null) ?? link.name) }
  }
  check()
  const password = 'password' in by ? await hashPassword(by.password) : null

  return tx(db, () => {
    // Looked at again: the link may have been used or replaced while the password was hashed.
    const link = check()
    db.prepare('UPDATE invitation SET used = ? WHERE token = ?').run(now, hashToken(token))
    if (link.kind === 'reset') {
      db.prepare('UPDATE person SET password = ? WHERE id = ?').run(password, link.person)
      db.prepare('DELETE FROM signin WHERE person = ?').run(link.person)
      db.prepare('DELETE FROM identity WHERE person = ?').run(link.person)
      endLinksOf(db, link.person)
      if (revokeKeys)
        db.prepare('UPDATE api_key SET revoked = ? WHERE person = ? AND revoked IS NULL').run(now, link.person)
      return personById(db, link.person)!
    }
    const id = insertPerson(db, { email: link.email, name: link.name, admin: false, password }, now)
    if (!('password' in by)) {
      if (db.prepare('SELECT 1 FROM identity WHERE issuer = ? AND subject = ?').get(by.issuer, by.subject))
        throw new HttpError(409, 'This account belongs to somebody here already')
      db.prepare('INSERT INTO identity (issuer, subject, person) VALUES (?, ?, ?)').run(by.issuer, by.subject, id)
    }
    return personById(db, id)!
  })
}
