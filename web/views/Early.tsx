// The warning that Claude compacts a session too early: on its card, above the wall, and in its panel.
import { type Early, inWordsOf, short } from '../model/context.ts'
import { Copy } from '../pages/Form.tsx'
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

// How many there are, above the wall.
export const EarlyCount = ({ n, lead }: { n: number; lead: () => void }) => n > 0 && (
  <button type="button" className="warns" onClick={lead} title="Claude compacts these earlier than you want. Show them in the list by context">
    <WarningSign /> {many(n, 'session')} {n === 1 ? 'compacts' : 'compact'} early
  </button>
)

// What to do about it. inContainer: its Claude folder is that of a group of containers.
export const Advice = ({ early, inContainer }: { early: Early; inContainer: boolean }) => (
  <div className="advice" role="group" aria-label="Claude compacts early">
    <p><strong><WarningSign /> {inWordsOf(early)}</strong></p>
    <p>In that session:</p>
    <Copy text={`/autocompact ${early.want}`} what="the command" />
    <p>For all that start later, in settings.json of {inContainer ? "the group's" : 'its'} Claude folder:</p>
    <Copy text={`"autoCompactWindow": ${early.want}`} what="the line" />
  </div>
)
