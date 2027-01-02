// Everything the server has of one session, in a panel over the page.
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { level } from '../../contract/load.ts'
import type { Details } from '../../contract/report.ts'
import type { Wall, WallSession } from '../../server/wall.ts'
import { call } from '../api.ts'
import { lacksLimits, readingOf } from '../model/accounts.ts'
import { compacting, contextStep, type Early, rests, short, usedOf } from '../model/context.ts'
import { partOf } from '../model/place.ts'
import { isPrivate, repoOf } from '../model/project.ts'
import { size } from '../model/size.ts'
import { agoInWords, lasting, when } from '../model/time.ts'
import { Dialog } from './Dialog.tsx'
import { Advice, RestAdvice, UnsizedAdvice } from './Early.tsx'
import { Bar } from './MachineLoad.tsx'
import { Person } from './Person.tsx'
import { aboutOf, projectOf, reasonOf, workOf } from './SessionTile.tsx'
import { StateMeaning } from './State.tsx'
import { HowLimits } from './Subscriptions.tsx'
import { many } from './words.ts'

// early: that Claude compacts it too early, by wish, the size in the profile, or by others. unsized: nobody knows
// it. later: it says it with its next answer.
type PanelProps = { wall: Wall; now: string; s: WallSession; early?: Early; unsized: boolean; later: boolean; wish: number | null; close: () => void; reload: () => Promise<void> }

export function SessionPanel({ wall, now, s, early, unsized, later, wish, close, reload }: PanelProps) {
  return (
    <Dialog className="panel" labelledBy="panel-title" close={close}>
      <button type="button" className="x" onClick={close}>Close</button>
      <StateMeaning state={s.state} since={agoInWords(s.since, now)} />
      <h2 id="panel-title">{workOf(wall, s)}</h2>
      {s.reason && <p>{reasonOf(s, now)}</p>}
      {aboutOf(s) && <p>{aboutOf(s)}</p>}
      {!s.mine && <Person s={s} />}
      {s.canDismiss && <Dismiss s={s} done={reload} />}
      {rests(s) && <RestAdvice s={s} />}
      {early && <Advice s={s} early={early} wish={wish} />}
      <Facts wall={wall} now={now} s={s} unsized={unsized} later={later} />
    </Dialog>
  )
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

type FactsProps = Pick<PanelProps, 'wall' | 'now' | 's' | 'unsized' | 'later'>

function Facts({ wall, now, s, unsized, later }: FactsProps) {
  const { epic, command, place, details: d = {} } = s
  const machine = wall.machines.find(m => m.id === s.machine)
  const part = place && partOf(place)
  const limits = d.limits ?? []
  const lacks = lacksLimits(d)
  return (
    <>
      <Section name="Where" rows={[
        ['Machine', machine && joined(machine.name, machine.os, machine.arch)],
        ['Place', place && joined(`screen ${place.screen}`, `desktop ${place.desktop}`,
          part !== undefined && `part ${part}`)],
        // With the limits of its own, where it has some.
        ['Container', s.container && joined(s.container.name, s.container.version, s.container.mode,
          s.container.cpus && many(s.container.cpus, 'core'), s.container.memoryBytes && size(s.container.memoryBytes))],
        ['Folder', d.folder],
        ['Added folders', d.addedFolders?.length && d.addedFolders.map((folder, i) => <div key={i}>{folder}</div>)],
      ]} />
      <Section name="Work" rows={[
        ['Project', projectOf(wall, s)],
        ['Epic', epic && joined(epic.key, epic.title)],
        ['Command', command && joined(`/${command.name}`, command.endedAt === undefined
          ? `started ${when(command.startedAt, now)}` : `ended ${when(command.endedAt, now)}`)],
        ['Repository', repoOf(s) && <bdi dir="auto">{repoOf(s)}</bdi>],
        // One's own card says where one works now, and a team may be told another. Only a project with an
        // identity of its own can have a team.
        ['A team gets', s.project !== undefined && !isPrivate(s.project) && s.repo !== repoOf(s) && s.repo
          && <bdi dir="auto">{s.repo}</bdi>],
        ['Branch', d.branch],
        ['Worktree', d.worktree],
        ['Lines changed', lines(d.linesAdded, d.linesRemoved)],
        ['Not committed', lines(d.uncommittedAdded, d.uncommittedRemoved)],
      ]} />
      <Section name="Claude" rows={[
        ['Account', joined(d.account, d.organization, d.plan)],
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
      {(d.contextPercent !== undefined || compacting(d) || unsized || later || limits.length > 0 || d.limitsAt || lacks) && (
        <section className="fulls">
          <h3>Context and limits</h3>
          {d.contextPercent !== undefined ? (
            <Fullness name="Context" percent={d.contextPercent} color={`ctx-${contextStep(d.contextPercent)}`}
              more={joined(usedOf(d), compacting(d))} />
          ) : compacting(d) && <p>{compacting(d)}</p>}
          {unsized && <UnsizedAdvice />}
          {later && <p className="slot">It says its size with its next answer.</p>}
          {limits.map((limit, i) => {
            const { label, percent, free, when, amount, period } = readingOf(limit, now)
            return <Fullness key={i} name={label} percent={percent} more={joined(amount && `${amount}${period}`,
              when && `${free ? 'free again since' : 'starts again'} ${when}`, limit.note)} />
          })}
          {d.limitsAt && <span className="slot">Limits as of {when(d.limitsAt, now)}</span>}
          {lacks && <p><HowLimits /></p>}
        </section>
      )}
      <Section name="Session" rows={[
        ['Name', d.name],
        ["Claude's title", d.title],
        ['ID', s.mine && s.id],
        ['Runs', s.kind === 'background' && 'in the background'],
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

const joined = (...parts: (string | 0 | false | undefined)[]): string => parts.filter(Boolean).join(', ')

const lines = (added?: number, removed?: number): string =>
  [added !== undefined && `+${added}`, removed !== undefined && `-${removed}`].filter(Boolean).join(' ')

// Red and yellow begin where they do for a machine's memory, but for the context, which has steps of its own.
type FullnessProps = { name: string; percent: number; color?: string; more?: string }
const Fullness = ({ name, percent, color = level('memory', percent), more }: FullnessProps) => (
  <div className="fullness">
    <Bar name={name} percent={percent} color={color} />
    {more && <span className="slot">{more}</span>}
  </div>
)
