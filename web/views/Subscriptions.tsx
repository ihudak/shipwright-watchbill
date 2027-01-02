// Above the wall: a card for each Claude account that one's own sessions use, and how near it is to its
// limits. A pressed one dims the sessions of the others, and moves none. Nothing of it is stored, and
// nobody else has any of it.
import { type ReactNode, useEffect, useState } from 'react'
import { level } from '../../contract/load.ts'
import type { Wall, WallSession } from '../../server/wall.ts'
import { type Account, accountsOf, found, inWords, lacksLimits, type Limit } from '../model/accounts.ts'
import { keyOf } from '../model/place.ts'
import { when } from '../model/time.ts'
import { Sign } from './State.tsx'
import { listed, many } from './words.ts'

const DOCS = 'https://github.com/ihudak/shipwright/blob/main/plugins/workflows-core/docs/commands/statusline.md'
const SIGNS = { good: '+', warn: '–', crit: '!', unknown: '?' } // as the machines have them
const OLD = 10 * 60_000 // a reading that says when it was made

// quiet, warning: what is said of the sessions in the line at the head, and what there is to warn of.
type Props = { wall: Wall; now: string; quiet: ReactNode; warning: ReactNode; children: (dims: (s: WallSession) => boolean) => ReactNode }

export function Subscriptions({ wall, now, quiet, warning, children }: Props) {
  const { accounts, unknown } = accountsOf(wall.sessions, now)
  const [chosen, press] = usePressed(accounts)
  const places = usePlaces(accounts.length)
  const lost = `${many(unknown.length, 'session')}: account not known`
  return (
    <>
      {accounts.length + unknown.length > 0 && (
        <section className="subs" aria-label="Subscriptions">
          {/* A line that is always there: what comes and goes on it moves nothing. */}
          <div className="subhead">
            <h2>Subscriptions</h2>
            {/* First what can be pressed, so that it stays where it is. */}
            {quiet}
            {unknown.length > 0 && <span className="slot cut" title={lost}>{lost}</span>}
            {warning}
          </div>
          {accounts.map((a) => {
            const pressed = a === chosen?.account
            const key = pressed ? chosen!.key : a.key
            return <Card key={key} a={a} now={now} pressed={pressed} press={() => press(key, a)} />
          })}
          {!accounts.length && <div className="sub unknown"><NoLimits /></div>}
          {Array.from({ length: places - Math.max(1, accounts.length) }, (_, i) => <div key={i} className="sub gone" />)}
        </section>
      )}
      {children(s => chosen !== undefined && !chosen.account.sessions.includes(s))}
    </>
  )
}

// What is pressed is the account of some sessions, and it is found by any of them: it can get a name, and
// its end can shift by seconds. key: that of the card when it was pressed, so that it stays the same one.
type Pressed = { key: string; sessions: string[] }

function usePressed(accounts: Account[]) {
  const [pressed, setPressed] = useState<Pressed>()
  const account = pressed && found(accounts, new Set(pressed.sessions))
  const press = (key: string, a: Account) =>
    setPressed(a === account ? undefined : { key, sessions: a.sessions.map(keyOf) })
  // One whose last session has gone lets go, or cards would stay dimmed with nothing to press.
  if (pressed && !account) setPressed(undefined)
  // Those that came to it since hold it too, once the first ones have gone.
  else if (pressed && account!.sessions.map(keyOf).join() !== pressed.sessions.join())
    setPressed({ key: pressed.key, sessions: account!.sessions.map(keyOf) })
  return [account && { key: pressed.key, account }, press] as const
}

// How many cards there is room for. The place of one that has gone stays free, or the whole wall would move.
// One is there from the start. While nobody sees the page, what is free goes.
function usePlaces(cards: number): number {
  const [most, setMost] = useState(1)
  if (cards > most) setMost(cards)
  useEffect(() => {
    const tidy = () => { if (document.visibilityState === 'hidden') setMost(1) }
    document.addEventListener('visibilitychange', tidy)
    return () => document.removeEventListener('visibilitychange', tidy)
  }, [])
  return Math.max(cards, most)
}

const [FROM, LINE, SEAT] = ['Limits come with', "Shipwright's status line",
  'the budget of an Enterprise seat with WORKFLOWS_STATUSLINE_PLAN_USAGE=1']
// Where limits come from.
export const HowLimits = () => <>{FROM} <a href={DOCS}>{LINE}</a>, {SEAT}</>

// The whole sentence where there is room for it, and else what leads to it. The panel has it too.
const NoLimits = () => (
  <p title={`${FROM} ${LINE}, ${SEAT}`}>
    <span className="whole"><HowLimits /></span>
    <span className="brief">Limits: <a href={DOCS}>how to get them</a></span>
  </p>
)

type CardProps = { a: Account; now: string; pressed: boolean; press: () => void }

function Card({ a, now, pressed, press }: CardProps) {
  const uses = a.using
    ? `${many(a.using, 'session')}, ${a.working || 'none'} ${a.working < 2 ? 'works' : 'work'}` : 'no session now'
  const more = [
    a.apart, uses, oldOf(a.limits, now), a.nearest && 'nearest to its limit',
    a.unnamed && 'Its name comes with the next session that you start on it',
  ].filter(Boolean).join(' · ')
  const title = a.limits.map(l => inWords(l) + (isOld(l, now) ? `, as of ${when(l.at!, now)}` : '')).join('\n')
  return (
    <div className={`sub ${a.level}${pressed ? ' open' : ''}`}>
      <div className="whose">
        <button type="button" aria-pressed={pressed} onClick={press}><b title={[a.name, a.apart].filter(Boolean).join(', ')}>{a.name}</b></button>
        {a.plan && <span className="chip cut">{a.plan}</span>}
        <Sign sign={SIGNS[a.level]} color={a.level}><span>{a.verdict}</span></Sign>
      </div>
      <div className="slot cut" title={more}>{more}</div>
      <div className="limits" title={title || undefined}>
        {barsOf(a.limits).map(l => <Bar key={l.key} limit={l} />)}
        {!a.limits.length && a.sessions.some(s => lacksLimits(s.details!)) && <NoLimits />}
      </div>
    </div>
  )
}

const isOld = ({ at }: Limit, now: string): boolean => at !== undefined && Date.parse(now) - Date.parse(at) > OLD

// "as of 25 min ago" where that is so of every limit, and else of which.
function oldOf(limits: Limit[], now: string): string {
  const read = limits.filter(l => l.at !== undefined)
  return [...Map.groupBy(read.filter(l => isOld(l, now)), l => when(l.at!, now))]
    .map(([ago, old]) => `${old.length < read.length ? `${listed(old.map(l => l.label))} ` : ''}as of ${ago}`).join(', ')
}

const PLACES = 4

// As many as there are places. Of more, the last place has the fullest of the rest.
function barsOf(limits: Limit[]): Limit[] {
  if (limits.length <= PLACES) return limits
  const rest = limits.slice(PLACES - 1)
  return [...limits.slice(0, PLACES - 1), rest.reduce((a, b) => (b.percent ?? 0) > (a.percent ?? 0) ? b : a)]
}

// Its sentences stand over each other, the whole one on top. One that does not fit goes to a second line, which
// does not show, and then the next one is seen: see theme.css. Only the whole one is there for a screen reader.
const Bar = ({ limit: { percent, said } }: { limit: Limit }) => (
  <div className={`limit ${percent === undefined ? 'unknown' : level('memory', percent)}`}>
    <span className="words">
      {said.map(({ lead, strong, tail }, i) => (
        <span key={i} className="fit" aria-hidden={i > 0 || undefined}>
          <span><span>{lead}</span>{strong && <b>{lead && ' '}{strong}</b>}<span>{tail}</span></span>
        </span>
      )).reverse()}
    </span>
    <span className="track"><u style={{ width: `${Math.floor(percent ?? 0)}%` }} /></span>
  </div>
)
