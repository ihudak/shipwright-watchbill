// The documentation names every setting of the server and every field that a reporter sends.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { EpicCheck, Report } from '../contract/report.ts'

const read = (name: string) => readFileSync(join(import.meta.dirname, '..', name), 'utf8')

// The names in backticks in the first column of the tables of a section, from its heading to the
// next one of the same level.
function listed(file: string, heading: string): string[] {
  const text = read(file)
  const start = text.indexOf(`\n## ${heading}\n`)
  expect(start, `${file} has no heading "${heading}"`).toBeGreaterThanOrEqual(0)
  const section = text.slice(start + 4).split('\n## ')[0]!
  return [...section.matchAll(/^\| `([^`]+)` \|/gm)].map(match => match[1]!)
}

type Schema = { properties?: Record<string, Schema>; items?: Schema }

// Every field of a schema, however deep: sessions[].details.costUsd
const fields = (schema: object, before = ''): string[] => Object.entries((schema as Schema).properties ?? {})
  .flatMap(([name, value]) => [
    before + name,
    ...fields(value, `${before}${name}.`),
    ...(value.items ? fields(value.items, `${before}${name}[].`) : []),
  ])

describe('the documentation', () => {
  test('docs/install.md explains each setting of Config once', () => {
    const type = /export type Config = \{\n([\s\S]*?)\n\}/.exec(read('server/config.ts'))![1]!
    const settings = [...type.matchAll(/^\s*([A-Z_]+)\??:/gm)].map(match => match[1]!)
    expect(settings).toContain('PUBLIC_URL')
    expect(listed('docs/install.md', 'Settings').sort()).toEqual(settings.sort())
  })

  test('the compose files pass on each setting that a person chooses', () => {
    const type = /export type Config = \{\n([\s\S]*?)\n\}/.exec(read('server/config.ts'))![1]!
    const settings = [...type.matchAll(/^\s*([A-Z_]+)\??:/gm)].map(match => match[1]!)
    for (const file of ['compose.yaml', 'compose.https.yaml'])
      for (const name of settings.filter(name => !['PORT', 'DATA_DIR'].includes(name))) // the image's own
        expect(read(file), `${name} in ${file}`).toContain(`      ${name}:`)
  })

  test('docs/what-is-sent.md lists each field of a report and of an Epic check', () => {
    expect(listed('docs/what-is-sent.md', 'The report')).toEqual(fields(Report))
    expect(listed('docs/what-is-sent.md', 'The Epic check')).toEqual(fields(EpicCheck))
  })
})
