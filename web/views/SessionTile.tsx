// One session, in the sizes the views need. Every one of them is a button that opens the panel.
import { Fragment, type ReactNode } from 'react'
import type { Place } from '../../contract/report.ts'
import type { Wall, WallSession } from '../../server/wall.ts'
import { lastPart, partOf, placeName, shortFolder } from '../model/place.ts'
import { NO_PROJECT, repoOf } from '../model/project.ts'
import { ago, agoInWords, byTime, until } from '../model/time.ts'
import { NO_MACHINE } from './MachineLoad.tsx'
import { Person } from './Person.tsx'
import { signOf, StateWord, wordOf } from './State.tsx'

export type ViewProps = { wall: Wall; now: string; open: (s: WallSession) => void }
type TileProps = ViewProps & { s: WallSession; dim?: boolean } // dim: another repository is picked

// Two people can have a session of the same id.
export const keyOf = (s: WallSession): string => `${s.person.id} ${s.id}`

export const projectOf = (wall: Wall, s: WallSession): string | undefined =>
  s.project && (wall.projects.find(p => p.id === s.project)?.name ?? s.project)

const titleOf = (wall: Wall, s: WallSession): string => s.epic?.key ?? projectOf(wall, s) ?? NO_PROJECT
export const workOf = (wall: Wall, s: WallSession): string =>
  [titleOf(wall, s), s.command?.name].filter(Boolean).join(' · ')

// What a session is about. One's own without a summary has the title that Claude made up. Of another's
// the page is not told it, and so shows nothing in place of an empty summary.
export const aboutOf = ({ summary, details }: WallSession): string | undefined =>
  summary.trim() || details?.title?.trim()

// Where a session works: its repository, and of one's own also the folder it was started in, as the
// status line shows it. Where the last part of the folder begins with the repository, as that of a second
// clone does, the folder stands alone, with that part set off. Of another's the page is not told the folder.
function whereIn(s: WallSession) {
  const repo = repoOf(s)
  const folder = s.details?.folder ? shortFolder(s.details.folder) : undefined
  const last = folder === undefined ? '' : lastPart(folder)
  const inFolder = repo !== undefined && folder !== undefined && last.startsWith(repo)
  const at = inFolder ? folder.lastIndexOf(last) : 0
  return {
    inFolder,
    chip: repo !== undefined && !inFolder && <span className="chip cut" dir="auto" title={repo}>{repo}</span>,
    // Cut at its start, by the style: the end of a path says more. What stands before the last part is
    // cut first.
    path: folder !== undefined && (inFolder
      ? (
        <span className="path split" title={folder}>
          <span><bdi dir="ltr">{folder.slice(0, at)}</bdi></span>
          <strong><bdi dir="auto">{last}</bdi></strong>
        </span>
      )
      : <span className="path" title={folder}><bdi dir="ltr">{folder}</bdi></span>),
    words: [!inFolder && repo, folder].filter(word => !!word) as string[],
  }
}

// Why a session waits for its person or has stopped. To a usage limit that names no end comes the one of
// the limit that is full, the later of two: the reporter may run in a container, which does not know the
// time zone of its person. An end before the session stopped is that of an earlier limit.
export function reasonOf({ reason, since, details }: WallSession, now: string): string | undefined {
  if (reason !== 'Usage limit') return reason
  const ends = (details?.limits ?? []).flatMap(({ percent, resetsAt }) => percent >= 100 && resetsAt ? [resetsAt] : [])
  const end = ends.sort(byTime).at(-1)
  return end !== undefined && byTime(since, end) < 0 ? `${reason} until ${until(end, now)}` : reason
}

// That comes first, then what it is about.
function linesOf(s: WallSession, now: string): string[] {
  const waits = s.state === 'needs-you' || s.state === 'stopped'
  return [waits && reasonOf(s, now), aboutOf(s)].filter(line => !!line) as string[]
}

const machineOf = (wall: Wall, s: WallSession) => wall.machines.find(m => m.id === s.machine)?.name

function Tile({ s, wall, now, open, dim, kind, lines, children }:
  TileProps & { kind: string; lines: string[]; children: ReactNode }) {
  const state = [wordOf(s.state), agoInWords(s.since, now), s.place && placeName(s.place)].filter(Boolean).join(', ')
  // In full, since a tile can cut it.
  const title = [state, workOf(wall, s), ...whereIn(s).words, ...lines].join('\n')
  return (
    <button type="button" className={`${kind} ${s.state}${dim ? ' dim' : ''}`} title={title}
      onClick={(e) => {
        e.currentTarget.focus() // Safari does not do this, and the panel gives the focus back
        open(s)
      }}>
      {children}
    </button>
  )
}

const When = ({ s, now }: { s: WallSession; now: string }) => <span className="when">{ago(s.since, now)}</span>
// Two lines at most, all in all.
const Text = ({ lines }: { lines: string[] }) => lines.length > 0 && (
  <span className="t">{lines.map((line, i) => <Fragment key={i}>{i > 0 && <br />}<span>{line}</span></Fragment>)}</span>
)

// What a session works on, each on a line of its own that does not wrap: see "A card whose lines are
// counted" in theme.css.
function Work({ s, wall }: { s: WallSession; wall: Wall }) {
  const { chip, path } = whereIn(s)
  return (
    <>
      <b>{titleOf(wall, s)}</b>
      {s.command && <span className="command">{s.command.name}</span>}
      {(chip || path) && <span className="folder">{chip}{path}</span>}
    </>
  )
}

// In the grid.
export function GridTile(p: TileProps) {
  const { s, now } = p
  const part = s.place && partOf(s.place)
  const lines = linesOf(s, now)
  return (
    <Tile {...p} kind="s card" lines={lines}>
      <span className="top">
        <StateWord state={s.state} bare /><When {...p} />
        {part !== undefined && <span className="slot">P{part}</span>}
      </span>
      <Work {...p} />
      <Text lines={lines} />
    </Tile>
  )
}

// In the paper drawing: with the place, the project, the account and the context.
export function PaperTile(p: TileProps) {
  const { s, wall, now } = p
  const context = s.details?.contextPercent
  const lines = linesOf(s, now)
  const about = [s.epic && projectOf(wall, s), s.details?.plan].filter(Boolean).join(' · ')
  const full = context !== undefined && `ctx ${Math.floor(context)}%`
  const last = [about, full].filter(Boolean).join(' · ')
  return (
    <Tile {...p} kind="s card" lines={last ? [...lines, last] : lines}>
      <span className="top">
        <StateWord state={s.state} /><When {...p} />
        {s.place && <span className="slot">{placeName(s.place)}</span>}
      </span>
      <Work {...p} />
      <Text lines={lines} />
      {/* What is too long is cut before the context, which changes and is looked for. */}
      {last && <span className="m">{about && <span>{about}</span>}{full && <span>{about && '· '}{full}</span>}</span>}
    </Tile>
  )
}

// With the machine and the place beside the state.
export function PlacedTile(p: TileProps) {
  const { s, wall, now } = p
  const lines = linesOf(s, now)
  const { chip, path } = whereIn(s)
  return (
    <Tile {...p} kind="s" lines={lines}>
      <span className="top">
        <StateWord state={s.state} /><When {...p} />
        <span className="slot">{[machineOf(wall, s), s.place && placeName(s.place)].filter(Boolean).join(' ')}</span>
      </span>
      <span className="work"><b>{workOf(wall, s)}</b>{chip}{path}</span>
      <Text lines={lines} />
    </Tile>
  )
}

// With the person. Its text is what the whole team sees, of one's own sessions too: the summary alone. The
// repository of one's own is where one works now, which can be another than the team is told, and one's own
// folder stands on it too.
export function TeamTile(p: TileProps) {
  const { s, wall } = p
  const lines = s.summary.trim() ? [s.summary] : []
  const { chip, path, inFolder } = whereIn(s)
  const repo = inFolder ? path : chip // stands right after the Epic: who is on which repository
  return (
    <Tile {...p} kind="s" lines={lines}>
      <span className="top">
        <Person s={s} />
        <span className="end"><StateWord state={s.state} /><When {...p} /></span>
      </span>
      <span className="work">
        {repo
          ? <><b>{titleOf(wall, s)}</b>{repo}{s.command && <b>{s.command.name}</b>}</>
          : <b>{workOf(wall, s)}</b>}
        {!inFolder && path}
      </span>
      <Text lines={lines} />
    </Tile>
  )
}

// In the list "Go here next". wide: with the place in words, and more of the session.
export function NextTile({ wide = false, ...p }: TileProps & { wide?: boolean }) {
  const { s, wall, now } = p
  const about = [s.epic && projectOf(wall, s), s.details?.plan].filter(Boolean).join(' · ')
  const lines = linesOf(s, now)
  const { chip, path } = whereIn(s)
  return (
    <Tile {...p} kind="s next" lines={lines}>
      <span className="where">
        <b>{machineOf(wall, s) ?? NO_MACHINE}</b> {s.place && <small>{whereOf(s.place, wide)}</small>}
      </span>
      <span className="what">
        <span className="work"><b>{workOf(wall, s)}</b>{chip}{path}</span>
        <Text lines={lines} />
        {wide && about && <span className="m">{about}</span>}
      </span>
      <span className="end"><StateWord state={s.state} /><span className="when">{agoInWords(s.since, now)}</span></span>
    </Tile>
  )
}

function whereOf(place: Place, wide: boolean): string {
  if (!wide) return placeName(place)
  const part = partOf(place)
  return `${place.screen === 1 ? '' : `screen ${place.screen}, `}desktop ${place.desktop}`
    + `${part === undefined ? '' : `, part ${part}`} (${placeName(place)})`
}

// In the small map: the sign alone, and the rest for a screen reader.
export function MapTile(p: TileProps) {
  const { s, wall, now } = p
  const lines = linesOf(s, now)
  return (
    <Tile {...p} kind="cell" lines={lines}>
      <span aria-hidden="true">{signOf(s.state)}</span>
      <span className="unseen">{[wordOf(s.state), workOf(wall, s), ...whereIn(s).words, ...lines].join(', ')}</span>
    </Tile>
  )
}
