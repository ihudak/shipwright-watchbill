// What the person who runs the server can do on its machine, while the server runs or not.
import { existsSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { linkFor } from './app.ts'
import { dbFile, readConfig } from './config.ts'
import { openDb } from './db.ts'
import { createReset, hasAdmin, normalEmail } from './people.ts'

const USAGE = 'Usage: node server/cli.ts reset-admin-password [--email <address>]'

function fail(line: string, code = 1): never {
  console.error(line)
  process.exit(code)
}

// The address given, if any, of a command that is known.
function read(): { email?: string } {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { email: { type: 'string' } } })
    if (positionals.join(' ') === 'reset-admin-password') return values
  } catch {
    // an option that is not known, or one without its value
  }
  return fail(USAGE, 2)
}

// A link that sets the password of the admin who was made first, or of the one with this address.
function resetAdminPassword(email: string | undefined): string {
  const config = readConfig(process.env)
  const file = dbFile(config)
  // Opening would make an empty database, where DATA_DIR is wrong.
  if (!existsSync(file)) throw new Error(`There is no database at ${file}. Check DATA_DIR`)
  const db = openDb(file)
  try {
    if (!hasAdmin(db)) throw new Error('There is no admin yet. Open the pages and set the server up')
    const address = email === undefined ? null : normalEmail(email)
    const admin = db.prepare(`SELECT id, email FROM person WHERE admin = 1 AND (?1 IS NULL OR email = ?1)
      ORDER BY created, rowid LIMIT 1`).get(address)
    if (!admin) throw new Error(`There is no admin with the address ${address}`)
    const link = linkFor(config, createReset(db, admin.id as string, Date.now()))
    return `Open within one day to set a new password for ${admin.email}: ${link}`
  } finally {
    db.close()
  }
}

const { email } = read()
try {
  console.log(resetAdminPassword(email))
} catch (error) {
  fail((error as Error).message)
}
