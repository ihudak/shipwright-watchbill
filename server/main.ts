// Starts the server.
import { mkdirSync } from 'node:fs'
import { buildApp } from './app.ts'
import { type Config, dbFile, readConfig } from './config.ts'
import { openDb } from './db.ts'
import { everyMinute } from './events.ts'

let config: Config
try {
  config = readConfig(process.env)
} catch (error) {
  console.error((error as Error).message)
  process.exit(1)
}

mkdirSync(config.DATA_DIR, { recursive: true })
const db = openDb(dbFile(config))
const app = buildApp({ db, config })

// What time alone changes. from: when it last worked.
let from = app.startedAt
const minute = setInterval(() => {
  try {
    const now = Date.now()
    everyMinute(app, from, now)
    from = now
  } catch (error) {
    console.error(`Error in the work of each minute: ${(error as Error).stack ?? error}`)
  }
}, 60_000)

// How long a stop waits for open connections. Only the tests give another time, as an argument.
const deadline = Number(process.argv[2] ?? 5000)
const cut = () => app.server.closeAllConnections()

// Takes no more requests, and closes the database once those running are answered. A connection
// that is still open at the deadline, or at a second signal, is cut.
let stopping: Promise<void> | undefined
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, () => {
    if (stopping) return cut()
    clearInterval(minute)
    stopping = app.close().then(() => db.close())
    setTimeout(cut, deadline).unref()
  })

await app.listen({ port: config.PORT, host: '0.0.0.0' })
console.log(`Listening on port ${config.PORT}`)
