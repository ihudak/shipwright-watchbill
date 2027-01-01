// The default view: the machines as rows and their desktops as columns, and beside it where to go next.
import type { WallMachine, WallSession } from '../../server/wall.ts'
import { goHereNext } from '../model/next.ts'
import { layOut, withoutMachine } from '../model/place.ts'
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
  const screens = [...Map.groupBy(columns, c => c.screen)]
  const several = screens.length > 1
  const nameOf = ({ screen, desktop }: typeof columns[number]) =>
    several ? `Screen ${screen}, desktop ${desktop}` : `Desktop ${desktop}`
  // By its place and not its number in the row: another column may come before it.
  const keyFor = ({ screen, desktop }: typeof columns[number]) => `${screen} ${desktop}`
  // Each session has room for an Epic's key, and the grid scrolls where that is more than there is.
  const widths = columns.map(c => `minmax(${Math.floor(c.width) * 6.3 + 0.5}rem, ${c.width}fr)`)
  const template = `10.5rem ${widths.join(' ') || 'minmax(12rem, 1fr)'}`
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

  return (
    <div className="scroll">
      <div className="matrix" style={{ gridTemplateColumns: template }}>
        {several && <span className="host" />}
        {several && screens.map(([screen, { length }]) => (
          <span key={screen} className="ch screen" style={{ gridColumn: `span ${length}` }}>Screen {screen}</span>
        ))}
        {columns.length > 0 && <span className="host" />}
        {columns.map(c => <span key={keyFor(c)} className="ch">Desktop {c.desktop}</span>)}

        {rows.map(({ machine, screens, desktops, loose }) => {
          const placed = desktops.some(d => d.length)
          return (
            <section key={machine.id} className="row" aria-label={machine.name}>
              <Host machine={machine} now={now} />
              {placed && columns.map((c, i) => screens.includes(c.screen) ? (
                <div key={keyFor(c)} className={desktops[i]!.length ? 'desk' : 'desk empty'} role="group"
                  aria-label={nameOf(c)}>
                  {desktops[i]!.length ? tiles(desktops[i]!) : 'free'}
                </div>
              ) : <div key={keyFor(c)} />)}
              {loose.length > 0 && (
                <>
                  {placed && <span className="host" />}
                  {unplaced(loose)}
                </>
              )}
              {!placed && !loose.length && <div className="desk empty none">no sessions</div>}
            </section>
          )
        })}

        {others.length > 0 && (
          <section className="row" aria-label={NO_MACHINE}>
            <UnknownHost />
            {unplaced(others)}
          </section>
        )}
      </div>
    </div>
  )
}

const Host = ({ machine, now }: { machine: WallMachine; now: string }) => (
  <div className="host"><h2>{machine.name}</h2><Verdict machine={machine} /><Loads machine={machine} now={now} /></div>
)
