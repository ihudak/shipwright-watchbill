// Everything the server has of one session, in a panel over the page.
import { type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { level } from '../../contract/load.ts'
import type { Details } from '../../contract/report.ts'
import type { Wall, WallSession } from '../../server/wall.ts'
import { call } from '../api.ts'
import { partOf } from '../model/place.ts'
import { agoInWords, lasting, when } from '../model/time.ts'
import { Bar } from './MachineLoad.tsx'
import { Person } from './Person.tsx'
import { projectOf, reasonOf, workOf } from './SessionTile.tsx'
import { StateMeaning } from './State.tsx'

type PanelProps = { wall: Wall; now: string; s: WallSession; close: () => void; reload: () => Promise<void> }

export function SessionPanel({ wall, now, s, close, reload }: PanelProps) {
  const panel = useDialog(close)
  // On the press and not on the click, which also comes when text is marked past the panel's edge.
  const closeBeside = (e: MouseEvent) => {
    if (e.target !== e.currentTarget) return
    e.preventDefault() // or the press would take the focus from the tile
    close()
  }
  return (
    <div className="veil" onMouseDown={closeBeside}>
      <div className="panel" role="dialog" aria-modal="true" aria-labelledby="panel-title" tabIndex={-1} ref={panel}>
        <button type="button" className="x" onClick={close}>Close</button>
        <StateMeaning state={s.state} since={agoInWords(s.since, now)} />
        <h2 id="panel-title">{workOf(wall, s)}</h2>
        <p>{s.summary}</p>
        {reasonOf(s) && <p>{reasonOf(s)}</p>}
        {!s.mine && <Person s={s} />}
        {s.canDismiss && <Dismiss s={s} done={reload} />}
        <Facts wall={wall} now={now} s={s} />
      </div>
    </div>
  )
}

// Keeps the focus inside while the panel is open, and gives it back afterwards. Escape closes it.
function useDialog(close: () => void) {
  const panel = useRef<HTMLDivElement>(null)
  const latest = useRef(close)
  useEffect(() => { latest.current = close })

  useEffect(() => {
    const before = document.activeElement
    const buttons = () => [...panel.current!.querySelectorAll('button')]
    buttons()[0]!.focus()

    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') latest.current()
      if (e.key !== 'Tab') return
      const all = buttons()
      const [first, last] = [all[0]!, all.at(-1)!]
      const at = all.indexOf(document.activeElement as HTMLButtonElement)
      if (e.shiftKey ? at > 0 : at >= 0 && at < all.length - 1) return // the browser's own step stays inside
      e.preventDefault()
      ;(e.shiftKey ? last : first).focus()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      // The tile is gone where its session is.
      if (before instanceof HTMLElement && before.isConnected) before.focus()
      else document.querySelector('main')?.focus()
    }
  }, [])
  return panel
}

// For a session that is silent or has crashed.
function Dismiss({ s, done }: { s: WallSession; done: () => Promise<void> }) {
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string>()
  const block = useRef<HTMLDivElement>(null)
  // Where it goes away while it has the focus, the panel takes it.
  useLayoutEffect(() => {
    const here = block.current!
    return () => {
      if (here.contains(document.activeElement)) here.closest<HTMLElement>('[role=dialog]')!.focus()
    }
  }, [])
  async function dismiss() {
    setSent(true)
    try {
      await call('POST', `/sessions/${encodeURIComponent(s.id)}/dismiss`)
      await done() // the panel closes when the session is gone from the wall
    } catch (e) {
      setError((e as Error).message)
    }
    setSent(false) // also where the wall could not be asked for
  }
  return (
    <div className="dismiss" ref={block}>
      <button type="button" onClick={sent ? undefined : dismiss} aria-disabled={sent}>Dismiss</button>
      <span className="slot">It leaves the wall. If its machine reports it again, it comes back.</span>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}

type Row = [name: string, value: ReactNode]

function Facts({ wall, now, s }: { wall: Wall; now: string; s: WallSession }) {
  const { epic, command, place, details: d = {} } = s
  const machine = wall.machines.find(m => m.id === s.machine)
  const part = place && partOf(place)
  const limits = d.limits ?? []
  return (
    <>
      <Section name="Where" rows={[
        ['Machine', machine && `${machine.name}, ${machine.os}`],
        ['Place', place && joined(`screen ${place.screen}`, `desktop ${place.desktop}`,
          part !== undefined && `part ${part}`)],
        ['Container', s.container],
        ['Folder', d.folder],
        ['Added folders', d.addedFolders?.length && d.addedFolders.map((folder, i) => <div key={i}>{folder}</div>)],
      ]} />
      <Section name="Work" rows={[
        ['Project', projectOf(wall, s)],
        ['Epic', epic && joined(epic.key, epic.title)],
        ['Command', command && joined(`/${command.name}`, command.endedAt === undefined
          ? `started ${when(command.startedAt, now)}` : `ended ${when(command.endedAt, now)}`)],
        ['Branch', d.branch],
        ['Worktree', d.worktree],
        ['Lines changed', lines(d.linesAdded, d.linesRemoved)],
        ['Not committed', lines(d.uncommittedAdded, d.uncommittedRemoved)],
      ]} />
      <Section name="Claude" rows={[
        ['Account', joined(d.account, d.plan)],
        ['Model', joined(d.model, d.effort && `effort ${d.effort}`,
          d.thinking !== undefined && `thinking ${d.thinking ? 'on' : 'off'}`)],
        ['Agent', d.agent],
        ['Claude Code', d.claudeVersion],
        ['Shipwright', d.shipwrightVersion],
        ['Running', d.runningMs !== undefined && lasting(d.runningMs)],
        ['Cost', d.costUsd !== undefined && `$${d.costUsd.toFixed(2)}`],
        ['Tokens', joined(...([['in', d.tokensIn], ['out', d.tokensOut], ['window', d.contextWindow]] as const)
          .map(([name, n]) => n !== undefined && `${name} ${short(n)}`))],
      ]} />
      {(d.contextPercent !== undefined || limits.length > 0) && (
        <section>
          <h3>Context and limits</h3>
          {d.contextPercent !== undefined && <Fullness name="Context" percent={d.contextPercent} />}
          {limits.map((limit, i) => (
            <Fullness key={i} name={limit.name} percent={limit.percent} more={moreOf(limit, now)} />
          ))}
        </section>
      )}
      <Section name="Session" rows={[
        ['Name', d.name],
        ['ID', s.mine && s.id],
        ['Started', when(s.startedAt, now)],
        ['Last heard of', when(s.lastSeen, now)],
      ]} />
    </>
  )
}

// Without the rows of which nothing is known, and without a heading over nothing.
function Section({ name, rows }: { name: string; rows: Row[] }) {
  const known = rows.filter(([, value]) => value)
  if (!known.length) return null
  return (
    <section>
      <h3>{name}</h3>
      <dl>{known.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    </section>
  )
}

const joined = (...parts: (string | false | undefined)[]): string => parts.filter(Boolean).join(', ')

const lines = (added?: number, removed?: number): string =>
  [added !== undefined && `+${added}`, removed !== undefined && `-${removed}`].filter(Boolean).join(' ')

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
const short = (n: number): string => compact.format(n).replace('K', 'k') // 610k, 1M

// Red and yellow begin where they do for a machine's memory.
const Fullness = ({ name, percent, more }: { name: string; percent: number; more?: string }) => (
  <div className="fullness">
    <Bar name={name} percent={percent} color={level('memory', percent)} />
    {more && <span className="slot">{more}</span>}
  </div>
)

function moreOf({ resetsAt, note }: NonNullable<Details['limits']>[number], now: string): string {
  const left = resetsAt === undefined ? undefined : Date.parse(resetsAt) - Date.parse(now)
  return joined(left !== undefined && (left > 0 ? `resets in ${lasting(left)}` : 'was reset since'), note)
}
