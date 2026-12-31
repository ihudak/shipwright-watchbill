// The paper drawing: a card for each machine, and on it each desktop as a split screen.
import type { WallSession } from '../../server/wall.ts'
import { layOut, withoutMachine } from '../model/place.ts'
import { colorOf, Loads, NO_MACHINE, UnknownHost, Verdict } from './MachineLoad.tsx'
import { keyOf, PlacedTile, type ViewProps } from './SessionTile.tsx'

export function Paper(p: ViewProps) {
  const { wall, now } = p
  const { columns, rows } = layOut(wall.machines, wall.sessions)
  const others = withoutMachine(wall.machines, wall.sessions)
  const tiles = (sessions: WallSession[]) => sessions.map(s => <PlacedTile key={keyOf(s)} s={s} more {...p} />)

  return (
    <div className="cards">
      {rows.map(({ machine: m, screens, desktops, loose }) => {
        const placed = desktops.some(d => d.length)
        return (
          <section key={m.id} className={`mach ${colorOf(m)}`} aria-label={m.name}>
            <div className="hd">
              <div className="host">
                <h2>{m.name}</h2>
                <span className="slot">{m.os}, {m.cores} cores, {Math.round(m.memoryBytes / 2 ** 30)} GB</span>
                <Verdict machine={m} />
              </div>
              <Loads machine={m} now={now} />
            </div>
            {placed && (
              <div className="desks">
                {columns.map(({ screen, desktop }, i) => screens.includes(screen) ? (
                  <div key={`${screen} ${desktop}`} role="group" aria-label={`Screen ${screen}, desktop ${desktop}`}>
                    <div className="dl" aria-hidden="true">Screen {screen}, desktop {desktop}</div>
                    <div className={desktops[i]!.length ? 'desk' : 'desk empty'}>
                      {desktops[i]!.length ? tiles(desktops[i]!) : 'free'}
                    </div>
                  </div>
                ) : <div key={`${screen} ${desktop}`} />)}
              </div>
            )}
            {placed && loose.length > 0 && (
              <div role="group" aria-label="Not placed">
                <div className="dl" aria-hidden="true">Not placed</div>
                <div className="flat">{tiles(loose)}</div>
              </div>
            )}
            {!placed && <div className="flat">{tiles(loose)}</div>}
          </section>
        )
      })}
      {others.length > 0 && (
        <section className="mach unknown" aria-label={NO_MACHINE}>
          <UnknownHost />
          <div className="flat">{tiles(others)}</div>
        </section>
      )}
    </div>
  )
}
