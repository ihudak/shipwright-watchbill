// One session, in the sizes the views need. Every one of them is a button that opens the panel.
import type { ReactNode } from 'react'
import type { Wall, WallSession } from '../../server/wall.ts'
import { partOf, placeName, shortFolder } from '../model/place.ts'
import { NO_PROJECT } from '../model/project.ts'
import { ago, agoInWords } from '../model/time.ts'
import { NO_MACHINE } from './MachineLoad.tsx'
import { Person } from './Person.tsx'
import { signOf, StateWord, wordOf } from './State.tsx'

export type ViewProps = { wall: Wall; now: string; open: (s: WallSession) => void }
type TileProps = ViewProps & { s: WallSession }

// Two people can have a session of the same id.
export const keyOf = (s: WallSession): string => `${s.person.id} ${s.id}`

export const projectOf = (wall: Wall, s: WallSession): string | undefined =>
  s.project && (wall.projects.find(p => p.id === s.project)?.name ?? s.project)

const titleOf = (wall: Wall, s: WallSession): string => s.epic?.key ?? projectOf(wall, s) ?? NO_PROJECT
export const workOf = (wall: Wall, s: WallSession): string =>
  [titleOf(wall, s), s.command?.name].filter(Boolean).join(' · ')

// Often the summary says it already.
export const reasonOf = (s: WallSession): string | undefined => s.reason === s.summary ? undefined : s.reason

const machineOf = (wall: Wall, s: WallSession) => wall.machines.find(m => m.id === s.machine)?.name

function Tile({ s, wall, now, open, kind, children }: TileProps & { kind: string; children: ReactNode }) {
  const state = [wordOf(s.state), agoInWords(s.since, now), s.place && placeName(s.place)].filter(Boolean).join(', ')
  // In full, since a tile can cut it.
  const title = [state, workOf(wall, s), s.summary, reasonOf(s)].filter(Boolean).join('\n')
  return (
    <button type="button" className={`${kind} ${s.state}`} title={title}
      onClick={(e) => {
        e.currentTarget.focus() // Safari does not do this, and the panel gives the focus back
        open(s)
      }}>
      {children}
    </button>
  )
}

const When = ({ s, now }: { s: WallSession; now: string }) => <span className="when">{ago(s.since, now)}</span>
const Reason = ({ s }: { s: WallSession }) => reasonOf(s) && <span className="t">{reasonOf(s)}</span>

// In the grid.
export function GridTile(p: TileProps) {
  const { s, wall } = p
  const part = s.place && partOf(s.place)
  return (
    <Tile {...p} kind="s">
      <span className="top">
        <StateWord state={s.state} bare /><When {...p} />
        {part !== undefined && <span className="slot">P{part}</span>}
      </span>
      <b>{titleOf(wall, s)}</b>
      {s.command && <span className="cut">{s.command.name}</span>}
      <span className="t">{s.summary}</span>
    </Tile>
  )
}

// With the place beside the state. more: also the project, the account and the context.
export function PlacedTile({ more = false, ...p }: TileProps & { more?: boolean }) {
  const { s, wall } = p
  const place = s.place && placeName(s.place)
  const context = s.details?.contextPercent
  const about = [
    s.epic && projectOf(wall, s), s.details?.plan, context !== undefined && `ctx ${Math.floor(context)}%`,
  ].filter(Boolean).join(' · ')
  return (
    <Tile {...p} kind="s">
      <span className="top">
        <StateWord state={s.state} /><When {...p} />
        <span className="slot">{more ? place : [machineOf(wall, s), place].filter(Boolean).join(' ')}</span>
      </span>
      <b>{workOf(wall, s)}</b>
      <span className="t">{s.summary}</span>
      {more && <Reason s={s} />}
      {more && about && <span className="m">{about}</span>}
    </Tile>
  )
}

// With the person. The others get no reason for a state.
export function TeamTile(p: TileProps) {
  const { s, wall } = p
  return (
    <Tile {...p} kind="s">
      <span className="top">
        <Person s={s} />
        <span className="end"><StateWord state={s.state} /><When {...p} /></span>
      </span>
      <b>{workOf(wall, s)}</b>
      <span className="t">{s.summary}</span>
    </Tile>
  )
}

// In the list "Go here next". wide: with the place in words, and more of the session.
export function NextTile({ wide = false, ...p }: TileProps & { wide?: boolean }) {
  const { s, wall, now } = p
  const about = [s.epic && projectOf(wall, s), s.details?.plan].filter(Boolean).join(' · ')
  return (
    <Tile {...p} kind="s next">
      <span className="where">
        <b>{machineOf(wall, s) ?? NO_MACHINE}</b> <small>{whereOf(s, wide)}</small>
      </span>
      <span className="what">
        <b>{workOf(wall, s)}</b>
        <span className="t">{s.summary}</span>
        <Reason s={s} />
        {wide && about && <span className="m">{about}</span>}
      </span>
      <span className="end"><StateWord state={s.state} /><span className="when">{agoInWords(s.since, now)}</span></span>
    </Tile>
  )
}

function whereOf({ place, details }: WallSession, wide: boolean): string | undefined {
  if (!place) return details?.folder && shortFolder(details.folder)
  if (!wide) return placeName(place)
  const part = partOf(place)
  return `${place.screen === 1 ? '' : `screen ${place.screen}, `}desktop ${place.desktop}`
    + `${part === undefined ? '' : `, part ${part}`} (${placeName(place)})`
}

// In the small map: the sign alone, and the rest for a screen reader.
export function MapTile(p: TileProps) {
  const { s, wall } = p
  return (
    <Tile {...p} kind="cell">
      <span aria-hidden="true">{signOf(s.state)}</span>
      <span className="unseen">{wordOf(s.state)}, {workOf(wall, s)}, {s.summary}</span>
    </Tile>
  )
}
