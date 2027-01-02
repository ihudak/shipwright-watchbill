// The one SQLite file that holds everything. Times are milliseconds.
import { DatabaseSync } from 'node:sqlite'

export type Db = DatabaseSync

export const DAY = 24 * 60 * 60 * 1000

// Each text takes the database one version further. A released one is never changed: add another.
export const UPGRADES = [
  `
  CREATE TABLE person (
    id TEXT NOT NULL PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT,
    picture TEXT,
    git_name TEXT,
    admin INTEGER NOT NULL,
    password TEXT,            -- none for one who signs in with Google or Microsoft only
    view TEXT,
    created INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE identity (
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    person TEXT NOT NULL REFERENCES person ON DELETE CASCADE,
    PRIMARY KEY (issuer, subject)
  ) STRICT;
  CREATE INDEX identity_person ON identity (person);

  CREATE TABLE signin (
    token TEXT NOT NULL PRIMARY KEY, -- the SHA-256 of the token
    person TEXT NOT NULL REFERENCES person ON DELETE CASCADE,
    expires INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX signin_person ON signin (person);

  CREATE TABLE invitation (
    token TEXT NOT NULL PRIMARY KEY, -- the SHA-256 of the token
    kind TEXT NOT NULL CHECK (kind IN ('invite', 'reset')),
    email TEXT,
    name TEXT,
    person TEXT REFERENCES person ON DELETE CASCADE, -- whose password a reset sets
    creator TEXT REFERENCES person ON DELETE CASCADE, -- the admin who made it, none from cli.ts
    expires INTEGER NOT NULL,
    used INTEGER,             -- when
    CHECK (CASE kind WHEN 'invite' THEN email IS NOT NULL ELSE person IS NOT NULL END)
  ) STRICT;
  CREATE INDEX invitation_person ON invitation (person);
  CREATE INDEX invitation_creator ON invitation (creator);

  CREATE TABLE api_key (
    id TEXT NOT NULL PRIMARY KEY,
    person TEXT NOT NULL REFERENCES person ON DELETE CASCADE,
    name TEXT NOT NULL,
    hash TEXT NOT NULL UNIQUE, -- the SHA-256 of the key
    created INTEGER NOT NULL,
    last_used INTEGER,
    revoked INTEGER           -- when
  ) STRICT;
  CREATE INDEX api_key_person ON api_key (person);

  CREATE TABLE project (
    id TEXT NOT NULL PRIMARY KEY CHECK (id NOT GLOB 'addr:*'), -- those are in private_project
    key_hash TEXT,            -- none: then no key is the right one
    -- Whether joining needs an admin. None: undecided. off: an admin decided that it does not.
    approval TEXT CHECK (approval IN ('admin', 'off')),
    created INTEGER NOT NULL
  ) STRICT;

  -- What is known of a person and a project. Whether they are in it is not among it: see membership.
  CREATE TABLE member (
    project TEXT NOT NULL REFERENCES project ON DELETE CASCADE,
    person TEXT NOT NULL REFERENCES person ON DELETE CASCADE,
    removed INTEGER NOT NULL DEFAULT 0, -- 1: by an admin
    let_in INTEGER NOT NULL DEFAULT 0, -- 1: by an admin other than this person
    key_hash TEXT,            -- of the key this person reported last
    proved TEXT,              -- the project's key that they last showed to have, as a hash
    says_approval INTEGER NOT NULL DEFAULT 0, -- 1: their last report said that joining needs the admin
    name TEXT,                -- of the project, as this person reported it
    named INTEGER,            -- the higher, the later they reported it, within the project
    servers TEXT,
    PRIMARY KEY (project, person)
  ) STRICT;
  CREATE INDEX member_person ON member (person);

  -- Who is in a project. It is worked out from the facts each time and stored nowhere, so that no
  -- order of reports and clicks leaves somebody in.
  CREATE VIEW membership AS
    SELECT m.project, m.person, person.admin, m.let_in, m.key_hash, m.says_approval, m.name, m.named, m.servers,
      coalesce(m.key_hash = p.key_hash, 0) AS key_matches,
      CASE
        WHEN m.removed THEN 'removed'
        WHEN m.let_in OR person.admin THEN 'member'
        WHEN p.approval IS NOT 'admin' AND m.proved = p.key_hash THEN 'member'
        ELSE 'pending'
      END AS status
    FROM member m JOIN project p ON p.id = m.project JOIN person ON person.id = m.person;

  -- A project without project.yml. Its id stands for an address, which two people can have in
  -- common. So each person has a row of their own, and nothing here is shared.
  CREATE TABLE private_project (
    person TEXT NOT NULL REFERENCES person ON DELETE CASCADE,
    id TEXT NOT NULL,         -- 'addr:' and a hash
    name TEXT NOT NULL,
    servers TEXT,
    PRIMARY KEY (person, id)
  ) STRICT;

  CREATE TABLE reporter (
    id TEXT NOT NULL,
    person TEXT NOT NULL REFERENCES person ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    machine TEXT,
    machine_json TEXT,
    last_seen INTEGER NOT NULL,
    bye INTEGER,
    PRIMARY KEY (person, id)
  ) STRICT;

  CREATE TABLE session (
    id TEXT NOT NULL,
    person TEXT NOT NULL REFERENCES person ON DELETE CASCADE,
    reporter TEXT NOT NULL,
    project TEXT,
    state TEXT NOT NULL,
    reason TEXT,
    since INTEGER NOT NULL,
    started INTEGER NOT NULL,
    crashed INTEGER,
    dismissed INTEGER,
    body_json TEXT NOT NULL,
    PRIMARY KEY (person, id)
  ) STRICT;
  CREATE INDEX session_project ON session (project);
  CREATE INDEX session_reporter ON session (person, reporter);

  CREATE TABLE setting (
    name TEXT NOT NULL PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;
  `,
  // The repository in which a session works: a name alone, which everybody who sees the session reads.
  'ALTER TABLE session ADD COLUMN repo TEXT',
  // Which list stands beside the wall, as view has which wall it is.
  'ALTER TABLE person ADD COLUMN list TEXT',
  // Below how many tokens Claude should not compact the sessions of this person. Nobody else is told it.
  'ALTER TABLE person ADD COLUMN compact_below INTEGER',
  // What a project without an identity has become, as this person's reports said. Another machine of
  // theirs can go on for days to report it under its address.
  `CREATE TABLE renamed_project (
    person TEXT NOT NULL REFERENCES person ON DELETE CASCADE,
    id TEXT NOT NULL CHECK (id GLOB 'addr:*'),
    project TEXT NOT NULL REFERENCES project ON DELETE CASCADE,
    PRIMARY KEY (person, id)
  ) STRICT`,
]

const version = (db: Db) => Number(db.prepare('PRAGMA user_version').get()!.user_version)

// Opens the file, or ':memory:', and brings its tables up to date. Only the tests give other upgrades.
export function openDb(file: string, upgrades = UPGRADES): Db {
  // The command line writes to the same file as the running server, so a writer waits for the other.
  // Foreign keys are off during the upgrades: dropping a table to make it anew would otherwise delete
  // the rows that refer to it. Inside a transaction they cannot be switched.
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: false, timeout: 5000 })
  try {
    // Before anything is written: a newer database stays as it is.
    if (version(db) > upgrades.length) throw new Error('This database is from a newer Watchbill')
    db.exec('PRAGMA journal_mode = WAL') // a database in memory keeps its own mode
    for (let done = false; !done;) {
      done = tx(db, () => {
        // Read inside the transaction: another process may have upgraded in the meantime.
        const from = version(db)
        if (from >= upgrades.length) return true
        db.exec(upgrades[from]!)
        const loose = db.prepare('PRAGMA foreign_key_check').get()
        if (loose)
          throw new Error(`Version ${from + 1} of the database would leave rows in the table ${loose.table} that refer to nothing`)
        db.exec(`PRAGMA user_version = ${from + 1}`)
        return false
      })
    }
    db.exec('PRAGMA foreign_keys = ON')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

// What an admin has set, and what the server notes for itself: a text under a name.
export const setting = (db: Db, name: string): string | undefined =>
  db.prepare('SELECT value FROM setting WHERE name = ?').get(name)?.value as string | undefined

export function keepSetting(db: Db, name: string, value: number): void {
  db.prepare('INSERT OR REPLACE INTO setting (name, value) VALUES (?, ?)').run(name, String(value))
}

// Runs the work in one transaction: all of it is kept, or none. It does not nest, and async work
// is refused, since what it writes after its first wait would be outside the transaction.
export const tx = <T>(db: Db, work: () => T): T => run('tx', 'COMMIT', db, work)

// Runs the work in one transaction like tx, and takes all of it back. For work that says what it found:
// so what would be is found out by the code that does it.
export const dryRun = <T>(db: Db, work: () => T): T => run('dryRun', 'ROLLBACK', db, work)

function run<T>(name: string, end: 'COMMIT' | 'ROLLBACK', db: Db, work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    if (result instanceof Promise) {
      result.catch(() => {}) // the error below is the one to report
      throw new Error(`${name}: the work must not be async`)
    }
    db.exec(end)
    return result
  } catch (error) {
    // SQLite ends the transaction by itself after some errors.
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}
