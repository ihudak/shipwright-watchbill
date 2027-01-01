// Writes contract/report.schema.json from contract/report.ts: `npm run contract`.
// The reporter, which is not written in TypeScript, tests itself against that file.
import { writeFileSync } from 'node:fs'
import { EpicCheck, EpicCheckAnswer, Report, ReportAnswer } from '../contract/report.ts'

// The file as a whole describes a report. The other messages are under $defs.
export function writtenSchema(): unknown {
  return JSON.parse(JSON.stringify({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Watchbill report',
    $ref: '#/$defs/Report',
    $defs: { Report, ReportAnswer, EpicCheck, EpicCheckAnswer },
  }))
}

if (import.meta.main) {
  const file = new URL('../contract/report.schema.json', import.meta.url)
  writeFileSync(file, `${JSON.stringify(writtenSchema(), null, 2)}\n`)
}
