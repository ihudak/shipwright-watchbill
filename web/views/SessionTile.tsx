// One session, in the sizes the views need. Every one of them is a button that opens the panel.
import { Fragment, type ReactNode } from 'react'
import type { Place } from '../../contract/report.ts'
import type { List } from '../../server/people.ts'
import type { Wall, WallSession } from '../../server/wall.ts'
import { goesOnAt } from '../model/accounts.ts'
import { compacting, contextStep, DECIDE_FROM, type Early, inWordsOf, UNSIZED, usedOf, type Warnings } from '../model/context.ts'
import { lastPart, partOf, placeName, shortFolder } from '../model/place.ts'
import { NO_PROJECT, repoOf } from '../model/project.ts'
import { again, ago, agoInWords } from '../model/time.ts'
import { EarlyMark, WarningSign } from './Early.tsx'
import { NO_MACHINE } from './MachineLoad.tsx'
import { Person } from './Person.tsx'
import { signOf, StateWord, wordOf } from './State.tsx'

// dims: whether something is picked that is not this session's. early: those that Claude compacts too early.
// unsized: those of which nobody says at which size it does. list: which one stands beside the wall. sought: of
// which of these somebody wants to see the first, in the list by context, until found.
export type ViewProps = {
  wall: Wall; now: string; open: (s: WallSession) => void; dims?: (s: WallSession) => boolean
  early: Warnings; unsized: ReadonlySet<WallSession>
  list: List; choose: (list: List) => void; sought?: 'early' | 'unsized'; found: () => void
}
type TileProps = ViewProps & { s: WallSession; dim?: boolean } // dim: another repository is picked

export { keyOf } from '../model/place.ts'

export const projectOf = (wall: Wall, s: WallSession): string | undefined =>
  s.project && (wall.projects.find(p => p.id === s.project)?.name ?? s.project)

const titleOf = (wall: Wall, s: WallSession): string => s.epic?.key ?? projectOf(wall, s) ?? NO_PROJECT
export const workOf = (wall: Wall, s: WallSession): string =>
  [titleOf(wall, s), s.command?.name].filter(Boolean).join(' · ')

// What a session is about. One's own without a summary has the title that Claude made up. Of another's
// the page is not told it, and so shows nothing in place of an empty summary.
export const aboutOf = ({ summary, details }: WallSession): string | undefined =>
  summary.trim() || details?.title?.trim()

// What a second clone has after the repository's name: bookstore-api-4, bookstore-api.2, bookstore-api_3.
const isClone = (folder: string, repo: string): boolean =>
  folder.startsWith(repo) && /^([-._]\d+)?$/.test(folder.slice(repo.length))

// Where a session works: its repository, and of one's own also the folder it was started in, as the
// status line shows it. Where the last part of the folder is the repository's name, or that of a second
// clone, the folder stands alone, with that part set off. Of another's the page is not told the folder.
function whereIn(s: WallSession) {
  const repo = repoOf(s)
  const folder = s.details?.folder ? shortFolder(s.details.folder) : undefined
  const last = folder === undefined ? '' : lastPart(folder)
  const inFolder = repo !== undefined && folder !== undefined && isClone(last, repo)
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

// Why a session waits for its person or has stopped. To a usage limit comes when it ends: the reporter may
// run in a container, which does not know the time zone of its person.
export function reasonOf({ reason, since, details }: WallSession, now: string): string | undefined {
  const end = reason === 'Usage limit' && goesOnAt(details?.limits ?? [], since)
  return end ? `${reason} until ${again(end, now)}` : reason
}

// That comes first, then what it is about.
function linesOf(s: WallSession, now: string): string[] {
  const waits = s.state === 'needs-you' || s.state === 'stopped'
  return [waits && reasonOf(s, now), aboutOf(s)].filter(line => !!line) as string[]
}

const machineOf = (wall: Wall, s: WallSession) => wall.machines.find(m => m.id === s.machine)?.name

function Tile({ s, wall, now, open, dims, dim = dims?.(s), early, unsized, kind, lines, children }:
  TileProps & { kind: string; lines: string[]; children: ReactNode }) {
  const state = [wordOf(s.state), agoInWords(s.since, now), s.place && placeName(s.place)].filter(Boolean).join(', ')
  // In full, since a tile can cut it.
  const title = [state, workOf(wall, s), ...whereIn(s).words, ...lines].join('\n')
  const more = [dim && 'dim', early.has(s) && 'early', unsized.has(s) && 'unsized'].filter(Boolean)
  return (
    <button type="button" className={[kind, s.state, ...more].join(' ')} title={title}
      onClick={(e) => {
        e.currentTarget.focus() // Safari does not do this, and the panel gives the focus back
        open(s)
      }}>
      {children}
    </button>
  )
}

const When = ({ s, now }: { s: WallSession; now: string }) => <span className="when">{ago(s.since, now)}</span>
// Two lines. Where there are two texts, the reason and what the session is about, each has one of them, so
// that the name a person gave it is always there; and what is cut of a usage limit is not its time.
const Text = ({ lines }: { lines: string[] }) => lines.length > 0 && (
  <span className={lines.length > 1 ? 't two' : 't'}>
    {lines.map((line, i) => (
      <Fragment key={i}>
        {i > 0 && <br />}
        <span>{i === 0 && lines.length > 1 ? line.replace(/^Usage limit (until .+)$/, '$1 · usage limit') : line}</span>
      </Fragment>
    ))}
  </span>
)

// How full the context is, by the steps of the status line.
const Context = ({ percent }: { percent: number }) => (
  <span className={`fill ctx-${contextStep(percent)}`}>
    <span className="track"><u style={{ width: `${Math.floor(percent)}%` }} /></span><span>{Math.floor(percent)}%</span>
  </span>
)

// The last line of one's own cards. What has no room is not shown: the effort goes first, then the model. In
// place of both stands the warning that Claude compacts the session too early, and last that nobody knows it.
function Foot({ s, early: all, unsized }: TileProps) {
  if (!hasFoot(s) && !unsized.has(s)) return null
  const { contextPercent, model, effort } = s.details!
  const early = all.get(s)
  return (
    <span className="foot">
      {contextPercent !== undefined && <Context percent={contextPercent} />}
      {early ? <EarlyMark early={early} /> : (
        <>
          {model && <span>{model}</span>}
          {effort && <span>{model && '· '}{effort}</span>}
          {unsized.has(s) && <span>compaction not known</span>}
        </>
      )}
    </span>
  )
}

export const hasFoot = ({ mine, details: d }: WallSession): boolean =>
  mine && (d?.contextPercent !== undefined || !!d?.compactAt || !!d?.model || !!d?.effort)

const earlyWords = (early?: Early): string | undefined => early && inWordsOf(early)

// The same in words, for the title, and what happens when the context is full.
function footOf({ s, early, unsized }: TileProps): string[] {
  if (!s.mine || !s.details) return []
  const { contextPercent, model, effort } = s.details
  return [
    [contextPercent !== undefined && `context ${Math.floor(contextPercent)}%`, model, effort && `effort ${effort}`]
      .filter(Boolean).join(', '),
    earlyWords(early.get(s)) ?? compacting(s.details) ?? (unsized.has(s) && UNSIZED),
  ].filter(line => !!line) as string[]
}

// What a session works on, each on a line of its own that does not wrap: see "A card whose lines are
// counted" in theme.css. team: the repository stands right after the Epic, since who is on which
// repository is what a team looks for.
function Work({ s, wall, team = false }: { s: WallSession; wall: Wall; team?: boolean }) {
  const { chip, path } = whereIn(s)
  const folder = (chip || path) && <span className="folder">{chip}{path}</span>
  return (
    <>
      <b>{titleOf(wall, s)}</b>
      {team && folder}
      {s.command && <span className="command">{s.command.name}</span>}
      {!team && folder}
    </>
  )
}

// In the grid.
export function GridTile(p: TileProps) {
  const { s, now } = p
  const part = s.place && partOf(s.place)
  const lines = linesOf(s, now)
  return (
    <Tile {...p} kind="s card" lines={[...lines, ...footOf(p)]}>
      <span className="top">
        <StateWord state={s.state} bare /><When {...p} />
        {part !== undefined && <span className="slot">P{part}</span>}
      </span>
      <Work {...p} />
      <Text lines={lines} />
      <Foot {...p} />
    </Tile>
  )
}

// In the paper drawing: with the place, the project and the plan.
export function PaperTile(p: TileProps) {
  const { s, wall, now } = p
  const lines = linesOf(s, now)
  const about = [s.epic && projectOf(wall, s), s.details?.plan].filter(Boolean).join(' · ')
  return (
    <Tile {...p} kind="s card" lines={[...lines, ...about ? [about] : [], ...footOf(p)]}>
      <span className="top">
        <StateWord state={s.state} /><When {...p} />
        {s.place && <span className="slot">{placeName(s.place)}</span>}
      </span>
      <Work {...p} />
      <Text lines={lines} />
      {about && <span className="m">{about}</span>}
      <Foot {...p} />
    </Tile>
  )
}

// By project: with the machine and the place beside the state.
export function PlacedTile(p: TileProps) {
  const { s, wall, now } = p
  const lines = linesOf(s, now)
  return (
    <Tile {...p} kind="s card" lines={[...lines, ...footOf(p)]}>
      <span className="top">
        <StateWord state={s.state} /><When {...p} />
        <span className="slot"><span>{machineOf(wall, s)}</span> {s.place && <span>{placeName(s.place)}</span>}</span>
      </span>
      <Work {...p} />
      <Text lines={lines} />
      <Foot {...p} />
    </Tile>
  )
}

// With the person. Its text is what the whole team sees, of one's own sessions too: the summary alone. The
// repository of one's own is where one works now, which can be another than the team is told, and one's own
// folder and foot stand on it too.
export function TeamTile(p: TileProps) {
  const { s } = p
  const lines = s.summary.trim() ? [s.summary] : []
  return (
    <Tile {...p} kind="s card person" lines={[...lines, ...footOf(p)]}>
      <span className="top">
        <Person s={s} />
        <span className="end"><StateWord state={s.state} /><When {...p} /></span>
      </span>
      <Work {...p} team />
      <Text lines={lines} />
      <Foot {...p} />
    </Tile>
  )
}

// In the list by context. Each entry has the same height, so that none moves another. Of what comes last, a
// warning or a question, what happens when the context is full, and the model, two lines are shown.
export function ContextTile(p: TileProps) {
  const { s, wall } = p
  const details = s.details ?? {}
  const { contextPercent, model, effort, autoCompact } = details
  const about = s.epic ? workOf(wall, s) : aboutOf(s) ?? workOf(wall, s)
  const warning = earlyWords(p.early.get(s))
  // One that works cannot be asked now, and one that has stopped does not answer. Where Claude compacts too
  // early, the answer is another size, and no compacting.
  const decide = !warning && (contextPercent ?? 0) >= DECIDE_FROM && (s.state === 'done' || s.state === 'needs-you')
  const byHand = decide && autoCompact === false
  const question = byHand ? 'Compact it soon: Claude does not do it by itself here.' : decide && 'Compact now, or let Claude do it?'
  const full = !warning && !byHand && (compacting(details) ?? (p.unsized.has(s) && UNSIZED))
  return (
    <Tile {...p} kind="s next ctx" lines={[about, ...question ? [question] : [], ...footOf(p)]}>
      <span className="where">
        <b>{machineOf(wall, s) ?? NO_MACHINE}</b> {s.place && <small>{placeName(s.place)}</small>}
        <span className="end"><StateWord state={s.state} /><When {...p} /></span>
      </span>
      <span className="cut">{about}</span>
      <span className="foot">
        {contextPercent !== undefined && <Context percent={contextPercent} />}<span>{usedOf(details)}</span>
      </span>
      <span className="says">
        {warning && <strong className="warned"><WarningSign /> {warning}</strong>}
        {question && <strong>{question}</strong>}
        {full && <span className="cut">{full}</span>}
        {(model || effort) && <span className="cut">{[model, effort].filter(Boolean).join(' · ')}</span>}
      </span>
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
  const lines = [...linesOf(s, now), earlyWords(p.early.get(s))].filter(line => !!line) as string[]
  return (
    <Tile {...p} kind="cell" lines={lines}>
      <span aria-hidden="true">{signOf(s.state)}</span>
      {p.early.has(s) && <span className="warns"><WarningSign /></span>}
      <span className="unseen">{[wordOf(s.state), workOf(wall, s), ...whereIn(s).words, ...lines].join(', ')}</span>
    </Tile>
  )
}
