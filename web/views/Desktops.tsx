// The desktops of a screen side by side. All that the styles are told is how many sessions and desktops
// have to fit beside each other. From that and from the width that is there they decide what goes below
// what: see "The desktops" in theme.css. What a session says or does has no part in it, so that nothing
// jumps when a report comes.
import { type CSSProperties, Fragment, type ReactNode } from 'react'
import { breaksOf } from '../model/place.ts'

// width: in sessions. spare: after the last one that the machine uses. It only keeps its place in the
// columns, and goes with them.
export type Shown = { key: string; width: number; label?: string; content?: ReactNode; spare?: boolean }

type Wide = { width: number }
const sessionsOf = (desktops: Wide[]): number => desktops.reduce((n, d) => n + d.width, 0)

export const roomFor = (desktops: Wide[]): CSSProperties =>
  ({ '--sessions': sessionsOf(desktops), '--desktops': desktops.length }) as CSSProperties

// The same for the whole grid: for the widest of its screens, for all of them, and for the fullest desktop.
export const roomForAll = (screens: Wide[][]): CSSProperties => ({
  ...roomFor(widest(screens)), '--all-sessions': sessionsOf(screens.flat()), '--all-desktops': screens.flat().length,
  '--fullest': Math.max(1, ...screens.flat().map(d => d.width)),
}) as CSSProperties

// The screen that needs the most room.
export const widest = <T extends Wide>(screens: T[][]): T[] =>
  screens.reduce((most, one) => sessionsOf(one) > sessionsOf(most) ? one : most, [])

// By their place and not their number in the row: another desktop may come before.
export const Desktops = ({ desktops }: { desktops: Shown[] }) => {
  const breaks = breaksOf(desktops.filter(d => !d.spare))
  return desktops.map(({ key, label, content, spare, ...d }, i) => {
    const className = spare ? 'place spare' : 'place'
    return (
      <Fragment key={key}>
        {i > 0 && (spare ? <i className="break spare" /> : <i className="break" style={roomFor(breaks[i - 1]!)} />)}
        {label === undefined ? <div className={className} style={roomFor([d])} /> : (
          <div className={className} style={roomFor([d])} role="group" aria-label={label}>
            <div className="dl" aria-hidden="true">{label}</div>
            <div className={content ? 'desk' : 'desk empty'}>{content || 'free'}</div>
          </div>
        )}
      </Fragment>
    )
  })
}
