// The default view: the machines as rows and their desktops as columns, and beside it where to go next.
import { Fragment, type ReactNode } from 'react'
import type { WallMachine, WallSession } from '../../server/wall.ts'
import { goHereNext } from '../model/next.ts'
import { layOut, withoutMachine } from '../model/place.ts'
import { Desktops, roomFor, roomForAll } from './Desktops.tsx'
import { Loads, NO_MACHINE, UnknownHost, Verdict } from './MachineLoad.tsx'
import { GridTile, keyOf, NextTile, type ViewProps } from './SessionTile.tsx'

export function GridAndList(p: ViewProps) {
  return (
    <div className="combo">
      <Grid {...p} />
      <GoHereNext {...p} />
    </div>
  )
}

export function GoHereNext({ wide = false, ...p }: ViewProps & { wide?: boolean }) {
  const next = goHereNext(p.wall.sessions)
  return (
    <section className={wide ? 'side wide' : 'side'} aria-label="Go here next">
      <h2 className={wide ? 'unseen' : undefined}>Go here next</h2>
      <div className="q">{next.map(s => <NextTile key={keyOf(s)} s={s} wide={wide} {...p} />)}</div>
      {!next.length && <p className="note">No session waits for you.</p>}
    </section>
  )
}

function Grid(p: ViewProps) {
  const { wall, now } = p
  const { columns, rows } = layOut(wall.machines, wall.sessions)
  const others = withoutMachine(wall.machines, wall.sessions)
  const screens = [...Map.groupBy(columns.map((c, i) => ({ ...c, i, key: `${c.screen} ${c.desktop}` })), c => c.screen)]
  const several = screens.length > 1
  const tiles = (sessions: WallSession[]) => sessions.map(s => <GridTile key={keyOf(s)} s={s} {...p} />)
  // Under desktop headings, what has no place says so, or it would seem to stand under the first.
  const unplaced = (sessions: WallSession[]) => columns.length === 0
    ? <div className="flat">{tiles(sessions)}</div>
    : (
      <div className="loose" role="group" aria-label="Not placed">
        <span className="slot" aria-hidden="true">not placed</span>
        <div className="flat">{tiles(sessions)}</div>
      </div>
    )
  // Every machine has the same desktops, as wide as the fullest on any machine, so that they stand in
  // line. Of a screen that a machine does not use, there is the place alone.
  const placed = (used: number[], desktops: WallSession[][], shown: boolean[]) => screens.map(([screen, columns], n) => (
    <Fragment key={screen}>
      {n > 0 && <i className={used.includes(screen) && screens.slice(0, n).some(([before]) => used.includes(before))
        ? 'break screens' : 'break spare'} />}
      <Desktops desktops={columns.map(({ key, width, desktop, i }) => ({
        key, width, spare: !shown[i],
        ...(used.includes(screen) && {
          label: several ? `Screen ${screen}, desktop ${desktop}` : `Desktop ${desktop}`,
          content: desktops[i]!.length > 0 && tiles(desktops[i]!),
        }),
      }))} />
    </Fragment>
  ))

  return (
    <div className={several ? 'matrix several' : 'matrix'} style={roomForAll(screens.map(([, desktops]) => desktops))}>
      {columns.length > 0 && (
        <Row className="heads" host={<div className="host" />}>
          {several && (
            <div className="line">
              {screens.map(([screen, desktops]) =>
                <span key={screen} className="place ch whole" style={roomFor(desktops)}>Screen {screen}</span>)}
            </div>
          )}
          <div className="line">
            {columns.map(c => (
              <span key={`${c.screen} ${c.desktop}`} className="place ch" style={roomFor([c])}>Desktop {c.desktop}</span>
            ))}
          </div>
        </Row>
      )}

      {rows.map(({ machine, screens: used, desktops, shown, loose }) => (
        <Row key={machine.id} name={machine.name} host={<Host machine={machine} now={now} />}>
          {used.length > 0 && <div className="line">{placed(used, desktops, shown)}</div>}
          {loose.length > 0 && unplaced(loose)}
          {!used.length && !loose.length && <div className="desk empty">no sessions</div>}
        </Row>
      ))}

      {others.length > 0 && <Row name={NO_MACHINE} host={<UnknownHost />}>{unplaced(others)}</Row>}
    </div>
  )
}

// A machine's load, and beside it its sessions.
function Row({ name, className = '', host, children }:
  { name?: string; className?: string; host: ReactNode; children: ReactNode }) {
  const parts = <>{host}<div className="body">{children}</div></>
  return name === undefined
    ? <div className={`row ${className}`} aria-hidden="true">{parts}</div>
    : <section className="row" aria-label={name}>{parts}</section>
}

const Host = ({ machine, now }: { machine: WallMachine; now: string }) => (
  <div className="host"><h2>{machine.name}</h2><Verdict machine={machine} /><Loads machine={machine} now={now} /></div>
)
