// The desktops of a screen side by side. All that the styles are told is how many sessions and desktops
// have to fit beside each other. From that and from the width that is there they decide what goes below
// what: see "The desktops" in theme.css. What a session says or does has no part in it, so that nothing
// jumps when a report comes.
import { type CSSProperties, Fragment, type ReactNode } from 'react'
import { breaksOf } from '../model/place.ts'

// width: in sessions.
export type Shown = { key: string; width: number; label?: string; content?: ReactNode }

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
  const breaks = breaksOf(desktops)
  return desktops.map((desktop, i) => (
    <Fragment key={desktop.key}>
      {i > 0 && <i className="break" style={roomFor(breaks[i - 1]!)} />}
      {desktop.label === undefined ? <div className="place" style={roomFor([desktop])} /> : (
        <div className="place" style={roomFor([desktop])} role="group" aria-label={desktop.label}>
          <div className="dl" aria-hidden="true">{desktop.label}</div>
          <div className={desktop.content ? 'desk' : 'desk empty'}>{desktop.content || 'free'}</div>
        </div>
      )}
    </Fragment>
  ))
}
