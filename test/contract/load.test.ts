import { expect, test } from 'vitest'
import { level, verdict } from '../../contract/load.ts'

const GB = 1024 ** 3

function m(
  load: { cpu: number; memory: number; disk: number },
  { gb = 64, sessions = 0, sessionsGb }: { gb?: number; sessions?: number; sessionsGb?: number } = {},
) {
  return {
    memoryBytes: gb * GB,
    sessions,
    load: {
      ...load,
      seenFrom: 'host' as const,
      ...(sessionsGb === undefined ? {} : { sessionsMemoryBytes: sessionsGb * GB }),
    },
  }
}

test('levels', () => {
  expect([74, 75, 89, 90].map(p => level('cpu', p))).toEqual(['good', 'warn', 'warn', 'crit'])
  expect([74, 75, 89, 90].map(p => level('memory', p))).toEqual(['good', 'warn', 'warn', 'crit'])
  expect([79, 80, 94, 95].map(p => level('disk', p))).toEqual(['good', 'warn', 'warn', 'crit'])
})

test('verdicts', () => {
  expect(verdict(m({ cpu: 91, memory: 40, disk: 10 })).text).toBe('Overloaded: move something')
  expect(verdict(m({ cpu: 20, memory: 83, disk: 10 })).text).toBe('Full: add nothing')
  expect(verdict(m({ cpu: 20, memory: 50, disk: 10 }, { gb: 64, sessions: 4, sessionsGb: 32 })).text).toBe('Room for 2 more')
  expect(verdict(m({ cpu: 20, memory: 38, disk: 84 })).text).toBe('Room for more, disk filling up')
  expect(verdict({ memoryBytes: 1, sessions: 0 }).text).toBe('Load not known')
})

test('the level of a verdict follows CPU and memory, not the disk', () => {
  expect(verdict(m({ cpu: 20, memory: 90, disk: 10 })).level).toBe('crit')
  expect(verdict(m({ cpu: 75, memory: 20, disk: 10 })).level).toBe('warn')
  expect(verdict(m({ cpu: 20, memory: 20, disk: 99 })).level).toBe('good')
  expect(verdict({ memoryBytes: 1, sessions: 0 }).level).toBe('unknown')
})

test('a disk that fills up is said on a full machine too', () => {
  expect(verdict(m({ cpu: 91, memory: 40, disk: 84 })).text).toBe('Overloaded: move something, disk filling up')
  expect(verdict(m({ cpu: 20, memory: 83, disk: 96 })).text).toBe('Full: add nothing, disk filling up')
})

test('the number of sessions there is room for', () => {
  // 75 % of 64 GB is 48 GB; half is used, so 16 GB are left.
  const room = (sessions: number, sessionsGb?: number) =>
    verdict(m({ cpu: 20, memory: 50, disk: 10 }, { sessions, ...(sessionsGb === undefined ? {} : { sessionsGb }) }))
  expect(room(1, 16).text).toBe('Room for 1 more')
  expect(room(1, 3.2).text).toBe('Room for 5 more')
  expect(room(1, 2).text).toBe('Room for more')
  expect(room(1, 17)).toEqual({ level: 'warn', text: 'Full: add nothing' })
  expect(room(0, 8).text).toBe('Room for more')
  expect(room(4, 0).text).toBe('Room for more')
  expect(room(4).text).toBe('Room for more')
})
