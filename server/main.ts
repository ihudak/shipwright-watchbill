// Starts the server.
import { mkdirSync } from 'node:fs'
import { buildApp } from './app.ts'
import { type Config, dbFile, readConfig } from './config.ts'
import { openDb } from './db.ts'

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

// Takes no more requests, and closes the database once those running are answered.
let stopping: Promise<void> | undefined
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, () => { stopping ??= app.close().then(() => db.close()) })

await app.listen({ port: config.PORT, host: '0.0.0.0' })
console.log(`Listening on port ${config.PORT}`)
