// Who needs me first: the list in full, and a small map of the machines.
import type { WallSession } from '../../server/wall.ts'
import { layOut } from '../model/place.ts'
import { GoHereNext } from './GridAndList.tsx'
import { colorOf, Loads, Verdict } from './MachineLoad.tsx'
import { keyOf, MapTile, type ViewProps } from './SessionTile.tsx'

export function NeedsMe(p: ViewProps) {
  const { wall, now } = p
  const { columns, rows } = layOut(wall.machines, wall.sessions)
  const cells = (sessions: WallSession[]) => sessions.map(s => <MapTile key={keyOf(s)} s={s} {...p} />)
  return (
    <div className="qwrap">
      <GoHereNext {...p} wide />
      <div className="map">
        {rows.map(({ machine: m, desktops, loose }) => (
          <section key={m.id} className={`mini ${colorOf(m)}`} aria-label={m.name}>
            <div className="top"><h2>{m.name}</h2><Verdict machine={m} /></div>
            <Loads machine={m} now={now} />
            {desktops.some(d => d.length) && (
              <div className="dz" style={{ gridTemplateColumns: `repeat(${columns.length}, 1fr)` }}>
                {columns.map(({ screen, desktop }, i) => (
                  <div key={`${screen} ${desktop}`} className="dd" title={`Screen ${screen}, desktop ${desktop}`}>
                    {cells(desktops[i]!)}
                  </div>
                ))}
              </div>
            )}
            {loose.length > 0 && <div className="dz"><div className="dd" title="Not placed">{cells(loose)}</div></div>}
          </section>
        ))}
      </div>
    </div>
  )
}
