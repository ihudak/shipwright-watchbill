import { describe, expect, test } from 'vitest'
import { isAllowed, type Report } from '../../contract/report.ts'
import { level } from '../../contract/load.ts'
import { createSimulation, type Settings } from '../../tools/simulate.ts'

const START = Date.parse('2027-01-01T12:00:00Z')
const EVERY = 5000
const HOUR = 720 // rounds

const rounds = (settings: Partial<Settings>, n: number): Report[][] => {
  const simulation = createSimulation({ names: 'all', scope: 'everything', seed: 1, ...settings })
  return Array.from({ length: n }, (_, i) => simulation.next(START + i * EVERY))
}
const REASONS = /Asks |Wants |Waits |Usage limit|Error from/
const sessionsOf = (reports: Report[]) => reports.flatMap(r => r.sessions)
const placed = (reports: Report[]) => sessionsOf(reports).filter(s => s.place).length
const counts = (reports: Report[]) => Object.fromEntries(
  Array.from(Map.groupBy(sessionsOf(reports), s => s.state), ([state, all]) => [state, all.length]))

// An hour of the simulator is thousands of reports, each looked at in full: long on a busy machine.
describe('the simulator', { timeout: 30_000 }, () => {
  test('begins with the 25 sessions on 4 machines of the mockup, and a container beside one', () => {
    const [first] = rounds({}, 1)
    expect(first).toHaveLength(5)
    expect(first!.every(isAllowed)).toBe(true)
    expect(sessionsOf(first!)).toHaveLength(25)
    expect(counts(first!)).toEqual({ 'needs-you': 3, stopped: 1, done: 5, working: 16 })
    expect(new Set(first!.map(r => r.machine!.name))).toEqual(new Set(['workstation', 'macbook', 'mini', 'homeserver']))
    expect(first!.filter(r => r.machine!.name === 'workstation').map(r => !!r.machine!.container).sort()).toEqual([false, true])
    expect(new Set(first!.map(r => r.reporter.id)).size).toBe(5)
    expect(first!.flatMap(r => r.projects).map(p => p.name).sort()).toContain('Lantern')
  })

  test.each([['all', 25], ['some', 10], ['none', 0]] as const)('with names %s, %i sessions have a place', (names, n) => {
    expect(placed(rounds({ names }, 1)[0]!)).toBe(n)
  })

  test('says why a session waits in its reason alone, and nothing of it to a team', () => {
    const all = sessionsOf(rounds({}, HOUR).flat())
    for (const s of all) {
      expect(s.reason !== undefined, s.state).toBe(s.state === 'needs-you' || s.state === 'stopped')
      expect(s.summary).not.toMatch(REASONS)
      expect(s.summary).not.toBe('')
      expect(s.details!.name).toBe(`S1D${s.place!.desktop}${s.place!.order}`)
      expect(s.place!.order).toMatch(new RegExp(`^P\\d ${s.summary}$`))
    }
    expect(all.filter(s => s.reason).every(s => REASONS.test(s.reason!))).toBe(true)
    expect(JSON.stringify(rounds({ scope: 'work' }, HOUR))).not.toMatch(REASONS)
  })

  test('a session that nobody named has no summary, and the title that Claude made up', () => {
    for (const s of sessionsOf(rounds({ names: 'some' }, 1)[0]!))
      if (s.place) expect(s.details!).not.toHaveProperty('title')
      else expect([s.summary, s.details!.title, s.details!.name]).toEqual(['', expect.stringMatching(/./), undefined])
  })

  test('names the repository of each session, by the last part of its folder or another', () => {
    const own = sessionsOf(rounds({}, 1)[0]!)
    expect(new Set(own.map(s => s.repo))).toEqual(new Set(
      ['bookstore-api', 'bookstore-web', 'orchard-app', 'lantern-firmware', 'notes', 'dotfiles', 'scripts']))
    const elsewhere = own.filter(s => s.details!.folder!.split('/').at(-1) !== s.repo)
    expect(elsewhere.length).toBeGreaterThan(0)
    expect(elsewhere.length).toBeLessThan(5)
    expect(own.map(s => s.details!.repo)).toEqual(own.map(s => s.repo))
    for (const s of sessionsOf(rounds({ scope: 'work' }, 1)[0]!)) expect(s.repo).toMatch(/^(bookstore-(api|web)|orchard-app)$/)
  })

  test('the container speaks once, so that its session turns grey', () => {
    const [first, second] = rounds({}, 2)
    expect(second).toHaveLength(4)
    expect(second!.some(r => r.machine!.container)).toBe(false)
    const inContainer = first!.find(r => r.machine!.container)!.sessions.map(s => s.id)
    expect(sessionsOf(second!).some(s => inContainer.includes(s.id))).toBe(false)
  })

  test('every report of an hour is allowed, counts up, and keeps the look of the mockup', () => {
    const all = rounds({}, HOUR)
    const seen = new Set<string>()
    const ended = new Set<string>()
    for (const [i, reports] of all.entries()) {
      for (const report of reports) {
        expect(isAllowed(report)).toBe(true)
        if (i) expect(report.reporter.seq).toBe(i + 1)
        for (const [kind, percent] of Object.entries(report.machine!.load!))
          if (kind === 'cpu' || kind === 'memory' || kind === 'disk')
            expect(level(kind, percent as number), `${report.machine!.name} ${kind}`)
              .toBe(level(kind, all[0]!.find(r => r.machine!.name === report.machine!.name)!.machine!.load![kind]))
        for (const end of report.ended) ended.add(end.how)
      }
      const sessions = sessionsOf(reports)
      for (const s of sessions) seen.add(s.state)
      const n = counts(reports)
      expect(sessions.length).toBeGreaterThanOrEqual(21) // one is in the silent container
      expect(sessions.length).toBeLessThanOrEqual(24 + (i ? 0 : 1))
      expect(n['needs-you'] ?? 0).toBeGreaterThanOrEqual(1)
      expect(n['needs-you'] ?? 0).toBeLessThanOrEqual(3)
      expect(n.done ?? 0).toBeLessThanOrEqual(5)
      expect(n.stopped ?? 0).toBeLessThanOrEqual(1)
      expect(n.working).toBeGreaterThanOrEqual(12)
    }
    expect(seen).toEqual(new Set(['needs-you', 'stopped', 'done', 'working']))
    expect(ended).toEqual(new Set(['closed', 'crashed']))
    const last = sessionsOf(all.at(-1)!)
    const first = sessionsOf(all[0]!)
    expect(last.filter(s => s.summary !== first.find(f => f.id === s.id)!.summary).length).toBeGreaterThan(5)
    expect(last.filter(s => s.command?.name !== first.find(f => f.id === s.id)!.command?.name).length).toBeGreaterThan(3)
  })

  test('a session with a command never says what one without a command does', () => {
    for (const seed of [1, 2, 3, 4, 5])
      for (const s of sessionsOf(rounds({ seed }, HOUR).flat()))
        if (s.command) expect(s.summary, s.command.name).not.toMatch(/brainstorming|clean-up|report script|terminal theme/)
  })

  // The wall of a real desk: two screens of two desktops, most of the work in containers, which name their
  // own system and report after the machine.
  describe('the wall of two screens', () => {
    const wall = 'screens'
    test('begins with 17 sessions on 3 machines, each in the place that a person gave it', () => {
      const [first] = rounds({ wall }, 1)
      expect(first!.every(isAllowed)).toBe(true)
      const places = Object.fromEntries(['workstation', 'homeserver', 'macbook'].map(name => [name,
        sessionsOf(first!.filter(r => r.machine!.name === name)).map(s => s.details!.name?.split(' ')[0]).sort()]))
      expect(places).toEqual({
        workstation: ['S1D1P1', 'S1D1P2', 'S1D1P3', 'S1D2P1', 'S1D2P4', 'S2D1P1', 'S2D1P2', 'S2D1P3', 'S2D2P1', 'S2D2P2', 'S2D2P3'],
        homeserver: ['S1D1P1', 'S1D1P2', 'S1D1P3', 'S1D2P2', 'S1D2P3'],
        macbook: [undefined],
      })
      expect(new Set(sessionsOf(first!).map(s => s.id)).size).toBe(17)
      expect(placed(first!)).toBe(16)
    })

    test('the containers report after their machine, and go on when it has said goodbye', () => {
      const [first, second] = rounds({ wall }, 2)
      const said = (reports: Report[]) => reports.filter(r => r.machine?.name === 'homeserver')
        .map(r => [r.machine!.os, !!r.machine!.container, !!r.reporter.bye])
      expect(said(first!)[0]).toEqual(['Debian 13', false, true])
      for (const reports of [said(first!).slice(1), said(second!)]) {
        expect(reports).toHaveLength(5)
        for (const one of reports) expect(one).toEqual(['Ubuntu 24.04', true, false])
      }
    })

    test('the folder of a second clone begins with the name of the repository', () => {
      const clones = sessionsOf(rounds({ wall }, 1)[0]!).filter(s => s.details!.folder!.startsWith('/workspace/'))
      expect(clones.length).toBeGreaterThan(8)
      for (const s of clones) expect(s.details!.folder).toMatch(new RegExp(`/${s.repo}-\\d$`))
    })

    test('every report of an hour is allowed, and the sessions stay', () => {
      for (const reports of rounds({ wall }, HOUR)) {
        expect(reports.every(isAllowed)).toBe(true)
        expect(sessionsOf(reports).length).toBeGreaterThanOrEqual(14)
      }
    })
  })

  test('every machine says how large its disk is', () => {
    for (const wall of ['mockup', 'screens'] as const)
      for (const r of rounds({ wall }, 2).flat()) expect(r.machine!.diskBytes).toBeGreaterThan(100e9)
  })

  test('a usage limit names no time, and the limit that is full says when it ends', () => {
    const all = sessionsOf(rounds({}, HOUR).flat())
    const stopped = all.filter(s => s.reason?.startsWith('Usage limit'))
    expect(stopped.length).toBeGreaterThan(0)
    for (const s of stopped)
      expect(s.details!.limits!.filter(l => l.percent === 100 && l.resetsAt! > s.since).map(l => l.window)).toEqual(['5h'])
    expect(new Set(stopped.map(s => s.reason))).toEqual(new Set(['Usage limit']))
  })

  test.each(['mockup', 'screens'] as const)('%s: three accounts, each on several machines, and one session whose is not known', (wall) => {
    const reports = rounds({ wall }, 1)[0]!
    const on = new Map<string, Set<string>>()
    for (const r of reports) for (const { details: d } of r.sessions)
      on.set(`${d!.organization ?? d!.account} ${d!.plan}`, (on.get(`${d!.organization ?? d!.account} ${d!.plan}`) ?? new Set()).add(r.machine!.name))
    expect([...on.keys()].sort()).toEqual(['Ana Max', 'Bookstore Ltd Enterprise', 'Orchard Ltd Team', 'undefined undefined'])
    for (const [account, machines] of on) expect(machines.size, account).toBeGreaterThanOrEqual(account.startsWith('undefined') ? 1 : 2)
    const all = sessionsOf(reports).map(s => s.details!)
    expect(all.filter(d => !d.accountId && !d.limits)).toHaveLength(1)
    expect(all.find(d => d.plan === 'Enterprise')!.limits).toEqual([{ name: 'usage', window: 'month', percent: expect.any(Number), spent: expect.any(Number), budget: 1000, currency: 'EUR' }])
    for (const d of all) for (const l of d.limits ?? []) expect(l.window).toBeDefined()
    const contexts = all.map(d => d.contextPercent!)
    expect([Math.min(...contexts), Math.max(...contexts)]).toEqual([3, 97])
  })

  test.each(['mockup', 'screens'] as const)('%s: sessions of which Claude compacts, does not, and of which that is not known', (wall) => {
    const all = rounds({ wall }, HOUR).flatMap(reports => sessionsOf(reports).map(s => s.details!))
    const kind = ({ compactAt, autoCompact }: typeof all[number]) => `${compactAt} ${autoCompact}`
    expect(new Set(all.map(kind))).toEqual(new Set(['1000000 true', '400000 true', 'undefined false', 'undefined undefined']))
    // What is told fits together: the percentage is one of the size that counts.
    for (const d of all) expect(d.tokensIn! / (d.compactAt ?? d.contextWindow!) * 100, kind(d)).toBeCloseTo(d.contextPercent!)
    // And one of each of the first two kinds is nearly full from the start.
    const first = sessionsOf(rounds({ wall }, 1)[0]!).map(s => s.details!).filter(d => d.contextPercent! >= 80)
    expect(new Set(first.map(d => d.autoCompact))).toEqual(new Set([true, false]))
    // On one machine they were forgotten: there Claude compacts early.
    const early = rounds({ wall }, 1)[0]!.filter(r => r.sessions.some(s => s.details!.compactAt === 400_000))
    expect(new Set(early.map(r => r.machine!.name))).toEqual(new Set(['homeserver']))
    expect(early.flatMap(r => r.sessions).every(s => s.details!.compactAt === 400_000)).toBe(true)
  })

  test('all sessions of an account tell of the same limits, which only grow until they start again', () => {
    const last = new Map<string, { end: string; percent: number }>()
    for (const reports of rounds({}, HOUR * 6)) for (const { details: d } of sessionsOf(reports)) for (const l of d!.limits ?? []) {
      const key = `${d!.accountId} ${l.name}`
      const before = last.get(key)
      if (before?.end === (l.resetsAt ?? '') && before.percent < 100) expect(l.percent, key).toBeGreaterThanOrEqual(before.percent)
      last.set(key, { end: l.resetsAt ?? '', percent: l.percent })
    }
    expect(last.size).toBe(5)
  })

  test('the same seed makes the same changes', () => {
    const told = (seed: number) => rounds({ seed }, 100).map(reports => reports.map(r => ({ ...r, reporter: r.reporter.seq })))
    expect(told(3)).toEqual(told(3))
    expect(told(3)).not.toEqual(told(4))
  })

  test('for a team it sends Orchard and Bookstore alone, and nothing about a machine', () => {
    const all = rounds({ scope: 'work' }, HOUR)
    for (const report of all.flat()) {
      expect(isAllowed(report)).toBe(true)
      expect(report.reporter.scope).toBe('work')
      expect(report.machine).toBeUndefined()
      expect(report.projects.map(p => p.name)).toEqual(['Orchard', 'Bookstore'])
    }
    expect(sessionsOf(all[0]!)).toHaveLength(13)
    expect(JSON.stringify(all)).not.toMatch(/Lantern|LAMP-|Dotfiles|\/home\//)
  })
})
