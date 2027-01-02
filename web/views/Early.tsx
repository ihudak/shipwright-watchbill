// The warning that Claude compacts a session too early: on its card, above the wall, and in its panel.
import { type ReactNode, useEffect } from 'react'
import type { WallSession } from '../../server/wall.ts'
import { type Early, inWordsOf, isEnough, short } from '../model/context.ts'
import { Copy } from '../pages/Form.tsx'
import { Link } from '../router.tsx'
import { many } from './words.ts'

const SIGN = '\u26A0\uFE0E' // as a letter, or some systems draw a picture in colors of their own

export const WarningSign = () => <span aria-hidden="true">{SIGN}</span>

// On a card. The style takes the words away where there is no room, and the size stays.
export const EarlyMark = ({ early }: { early: Early }) => (
  <span className="warns">
    <span className="unseen">Warning: {inWordsOf(early)}</span>
    <span aria-hidden="true">{SIGN} <span className="what">compacts near </span>{short(early.at)}</span>
  </span>
)

export const earlyInWords = (n: number): string => `${many(n, 'session')} ${n === 1 ? 'compacts' : 'compact'} early`

// How many there are, above the wall.
export const EarlyCount = ({ n, lead }: { n: number; lead: () => void }) => n > 0 && (
  <button type="button" className="warns" onClick={lead} title="Claude compacts these earlier than you want. Show them in the list by context">
    <WarningSign /> {earlyInWords(n)}
  </button>
)
// And of how many nobody knows it, which is no warning. wanted: somebody has said which size they want, so it
// stands where the warning would. On a phone the style takes some of its words away.
export const UnsizedCount = ({ n, wanted, lead }: { n: number; wanted: boolean; lead: () => void }) => n > 0 && (
  <button type="button" className={wanted ? 'slot cut wanted' : 'slot cut'} onClick={lead}
    title="Nobody knows near which size Claude compacts these. Show them in the list by context">
    <span className="n">{many(n, 'session')}:</span> <span className="what">size of</span> compaction not known
  </button>
)

// Its tab shows the warning too, and a screen reader says it when it comes.
// signedOut: nobody is told anything here any more.
export function useTitle(early: number, signedOut: boolean): void {
  useEffect(() => {
    document.title = signedOut ? 'Signed out · Watchbill' : early ? `${SIGN} ${early} · Watchbill` : 'Watchbill'
    return () => { document.title = 'Watchbill' }
  }, [early, signedOut])
}
export const EarlySaid = ({ n }: { n: number }) =>
  <div className="unseen" aria-live="polite">{n > 0 && `Warning: ${earlyInWords(n)}`}</div>

const folderOf = (s: WallSession): string => `settings.json of ${s.container ? "the group's" : 'its'} Claude folder`

type AdviceProps = { name: string; quiet?: boolean; children: ReactNode }
const Box = ({ name, quiet = false, children }: AdviceProps) =>
  <div className={quiet ? 'advice quiet' : 'advice'} role="group" aria-label={name}>{children}</div>

// What to do about it. wish: the size in the profile.
export const Advice = ({ s, early: { want, why, ...early }, wish }: { s: WallSession; early: Early; wish: number | null }) => {
  const set = s.details?.compactSet
  return (
    <Box name="Claude compacts early">
      <p><strong><WarningSign /> {inWordsOf({ want, why, ...early })}</strong></p>
      <p>In that session:</p>
      {s.state === 'working' && (
        <p>
          Press Esc first to have it at once, then tell it to go on. Else Claude may take it only at the end of its
          turn.
        </p>
      )}
      <Copy text={`/autocompact ${want}`} what="the command" />
      {set && (
        <p>
          Its settings already say {short(set)}. It was started before that, or with another size (--autocompact,
          --settings), or your organization sets one.
        </p>
      )}
      {!(set && isEnough(set, want)) && (
        <>
          <p>For all that start later, in {folderOf(s)}:</p>
          <Copy text={`"autoCompactWindow": ${want}`} what="the line" />
          <p>A size that /autocompact has saved for one model, in "modelSettings", wins over it.</p>
        </>
      )}
      {why === 'wish' && wish
        ? <p>You want at least {short(wish)}: change that in your <Link to="/profile">profile</Link>.</p>
        : <p>Which size you want, you can say in your <Link to="/profile">profile</Link>.</p>}
    </Box>
  )
}

// Where nobody knows the size.
export const UnsizedAdvice = () => (
  <Box name="Size of compaction" quiet>
    <p>Nobody knows here near which size Claude compacts. In that session, /autocompact without a size shows it at once.</p>
    <p>Shipwright's status line says it here. This command of Shipwright's plugin workflows-core puts it in:</p>
    <Copy text="/workflows-core:statusline" what="the command" />
    <p>It takes Claude Code 2.1.336 or a newer one.</p>
  </Box>
)

// Nobody here knows whether that is switched off already, so it is no warning. But it comes within the hour.
export const RestAdvice = ({ s }: { s: WallSession }) => (
  <Box name="Compaction at rest" quiet>
    <p>Claude also compacts a conversation that rests for about an hour.</p>
    <p>For this session: <code>/config</code>, the row <b>Idle compaction</b>. It applies right away.</p>
    <p>For all that start later, in {folderOf(s)}:</p>
    <Copy text={'"idleCompaction": false'} what="the setting" />
  </Box>
)
