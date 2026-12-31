// What the tests of the server share.
import { randomUUID } from 'node:crypto'
import { type Db, openDb } from '../server/db.ts'

export const memoryDb = (): Db => openDb(':memory:')

export function addPerson(db: Db, name = 'Ana'): string {
  const id = randomUUID()
  db.prepare('INSERT INTO person (id, email, name, admin, created) VALUES (?, ?, ?, 0, 0)')
    .run(id, `${name.toLowerCase()}@example.com`, name)
  return id
}
