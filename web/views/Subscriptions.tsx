// Above the wall: a card for each Claude account that one's own sessions use, and how near it is to its
// limits. A pressed one dims the sessions of the others, and moves none. Nothing of it is stored, and
// nobody else has any of it.
import { type ReactNode, useState } from 'react'
import { level } from '../../contract/load.ts'
import type { Wall, WallSession } from '../../server/wall.ts'
import { type Account, accountsOf, type Limit } from '../model/accounts.ts'
import { when } from '../model/time.ts'
import { Sign } from './State.tsx'
import { many } from './words.ts'

const DOCS = 'https://github.com/ihudak/shipwright/blob/main/plugins/workflows-core/docs/commands/statusline.md'
const SIGNS = { good: '+', warn: '–', crit: '!', unknown: '?' } // as the machines have them
const OLD = 10 * 60_000 // a reading that says when it was made

type Props = { wall: Wall; now: string; children: (dims: (s: WallSession) => boolean) => ReactNode }

export function Subscriptions({ wall, now, children }: Props) {
  const [picked, setPicked] = useState<string>()
  const accounts = accountsOf(wall.sessions, now)
  const chosen = accounts.find(a => a.key === picked)
  // One whose last session has gone lets go, or cards would stay dimmed with nothing to press.
  if (picked !== undefined && !chosen) setPicked(undefined)
  const none = accounts.every(a => !a.limits.length)
  const first = accounts.find(a => !isSeat(a))
  return (
    <>
      {accounts.length > 0 && (
        <section className="subs" aria-label="Subscriptions">
          {accounts.map(a => (
            <Card key={a.key} a={a} now={now} pressed={a === chosen} tell={none && a === first}
              press={() => setPicked(a === chosen ? undefined : a.key)} />
          ))}
        </section>
      )}
      {children(s => chosen !== undefined && !chosen.sessions.includes(s))}
    </>
  )
}

// A seat of an Enterprise has a budget for the month alone.
const isSeat = ({ plan }: Account): boolean => /enterprise/i.test(plan ?? '')

// tell: where the limits come from.
type CardProps = { a: Account; now: string; pressed: boolean; press: () => void; tell: boolean }

function Card({ a, now, pressed, press, tell }: CardProps) {
  const uses = a.using
    ? `${many(a.using, 'session')}, ${a.working || 'none'} ${a.working < 2 ? 'works' : 'work'}` : 'no session now'
  const old = a.at !== undefined && Date.parse(now) - Date.parse(a.at) > OLD && `as of ${when(a.at, now)}`
  const more = [
    uses, a.nearest && 'nearest to its limit', old, a.unnamed && 'Its name comes with the next session that you start on it',
  ].filter(Boolean).join(' · ')
  const blank = a.key === 'unknown'
  return (
    <div className={`sub ${a.level}${blank && !tell ? ' none' : ''}${pressed ? ' open' : ''}`}>
      <div className="whose">
        <button type="button" aria-pressed={pressed} onClick={press}><b title={a.name}>{a.name}</b></button>
        {a.plan && <span className="chip cut">{a.plan}</span>}
        {/* Of an account that is not known there is nothing to say but how many use it. */}
        {!blank && <Sign sign={SIGNS[a.level]} color={a.level}><span>{a.verdict}</span></Sign>}
      </div>
      <div className="slot cut" title={more}>{more}</div>
      <div className="limits" title={a.limits.map(inWords).join('\n') || undefined}>
        {barsOf(a.limits).map(l => <Bar key={l.label} limit={l} />)}
        {isSeat(a) && !a.limits.some(l => l.label === 'Month') ? (
          <p>The amount of the month comes with <a href={DOCS}>WORKFLOWS_STATUSLINE_PLAN_USAGE=1</a></p>
        ) : tell && <p>Limits come with <a href={DOCS}>Shipwright's status line</a></p>}
      </div>
    </div>
  )
}

const PLACES = 4

// As many as there are places. Of more, the last place has the fullest of the rest.
function barsOf(limits: Limit[]): Limit[] {
  if (limits.length <= PLACES) return limits
  const rest = limits.slice(PLACES - 1)
  return [...limits.slice(0, PLACES - 1), rest.reduce((a, b) => (b.percent ?? 0) > (a.percent ?? 0) ? b : a)]
}

const saidOf = ({ percent, amount, free }: Limit): string =>
  amount ?? (percent === undefined || free ? '' : `${Math.floor(percent)}%`)

const inWords = (l: Limit): string => [[l.label, saidOf(l)].filter(Boolean).join(' '), l.words, l.note && `(${l.note})`]
  .filter(Boolean).join(', ')

// The number is cut and not rounded, as that of a machine's load.
function Bar({ limit: l }: { limit: Limit }) {
  const [, again, time] = /^starts (again )?(.*)$/.exec(l.words) ?? [undefined, undefined, l.words]
  const said = saidOf(l)
  return (
    <div className={`limit ${l.percent === undefined ? 'unknown' : level('memory', l.percent)}`}>
      <span className="words">
        {l.label}{said && <b> {said}</b>}
        {time && (
          <span>, {again && <><span className="starts">starts </span><span className="again">{again}</span></>}{time}</span>
        )}
      </span>
      <span className="track"><u style={{ width: `${Math.floor(l.percent ?? 0)}%` }} /></span>
    </div>
  )
}
