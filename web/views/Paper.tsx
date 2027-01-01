// The paper drawing: a card for each machine, and on it each desktop as a split screen.
import type { WallSession } from '../../server/wall.ts'
import { layOut, withoutMachine } from '../model/place.ts'
import { size } from '../model/size.ts'
import { Desktops, roomFor, type Shown, widest } from './Desktops.tsx'
import { colorOf, Loads, NO_MACHINE, UnknownHost, Verdict } from './MachineLoad.tsx'
import { keyOf, PlacedTile, type ViewProps } from './SessionTile.tsx'
import { many } from './words.ts'

// As many sessions stand beside each other on a desktop, and a desktop that is free has room for one.
const widthOf = (sessions: WallSession[]): number => Math.min(4, Math.max(1, sessions.length))

export function Paper(p: ViewProps) {
  const { wall, now } = p
  const { columns, rows } = layOut(wall.machines, wall.sessions)
  const others = withoutMachine(wall.machines, wall.sessions)
  const tiles = (sessions: WallSession[]) => sessions.map(s => <PlacedTile key={keyOf(s)} s={s} more {...p} />)

  return (
    <div className="cards">
      {rows.map(({ machine: m, screens: used, desktops, loose }) => {
        const shown = columns.map(({ screen, desktop }, i) => ({
          screen, key: `${screen} ${desktop}`, label: `Screen ${screen}, desktop ${desktop}`,
          width: widthOf(desktops[i]!), content: desktops[i]!.length > 0 && tiles(desktops[i]!),
        } satisfies Shown & { screen: number })).filter(d => used.includes(d.screen))
        const screens = [...Map.groupBy(shown, d => d.screen)]
        return (
          <section key={m.id} className={`mach ${colorOf(m)}`} aria-label={m.name}
            style={roomFor(widest<{ width: number }>([...screens.map(([, all]) => all), [{ width: widthOf(loose) }]]))}>
            <div className="hd">
              <div className="host">
                <h2>{m.name}</h2>
                <span className="slot">{m.os}, {many(m.cores, 'core')}, {size(m.memoryBytes)}</span>
                <Verdict machine={m} />
              </div>
              <Loads machine={m} now={now} />
            </div>
            {screens.map(([screen, all]) => <div key={screen} className="line"><Desktops desktops={all} /></div>)}
            {screens.length > 0 && loose.length > 0 && (
              <div role="group" aria-label="Not placed">
                <div className="dl" aria-hidden="true">Not placed</div>
                <div className="flat">{tiles(loose)}</div>
              </div>
            )}
            {!screens.length && <div className="flat">{tiles(loose)}</div>}
          </section>
        )
      })}
      {others.length > 0 && (
        <section className="mach unknown" aria-label={NO_MACHINE} style={roomFor([{ width: widthOf(others) }])}>
          <UnknownHost />
          <div className="flat">{tiles(others)}</div>
        </section>
      )}
    </div>
  )
}
