// How full a machine is, and whether it can take more.
import { level } from '../../contract/load.ts'
import type { WallMachine } from '../../server/wall.ts'
import { when } from '../model/time.ts'
import { Sign } from './State.tsx'

const SIGNS: Record<string, string> = { good: '+', warn: '–', crit: '!' }

// Over sessions of which the machine is not known.
export const NO_MACHINE = 'Machine not known'
export const UnknownHost = () => (
  <div className="host">
    <h2>{NO_MACHINE}</h2>
    <span className="slot">This server is not told where these run.</span>
  </div>
)

export const colorOf = (m: WallMachine): string => m.verdict.level in SIGNS ? m.verdict.level : 'unknown'

export function Verdict({ machine: m }: { machine: WallMachine }) {
  const sign = SIGNS[m.verdict.level] ?? (m.signal === 'no-sessions' ? '0' : '?')
  return <span className="verdict"><Sign sign={sign} color={colorOf(m)}><span>{m.verdict.text}</span></Sign></span>
}

// The number is cut and not rounded: 89.6 is not red yet, and must not read as 90.
export function Bar({ name, percent, color }: { name: string; percent: number; color: string }) {
  const whole = `${Math.floor(percent)}%`
  return (
    <div className={`load ${color}`}>
      <span>{name}</span><span className="track"><u style={{ width: whole }} /></span><span>{whole}</span>
    </div>
  )
}

// The load of a machine that is not heard of is an old one.
export function Loads({ machine: { load, loadAt, signal }, now }: { machine: WallMachine; now: string }) {
  if (!load) return null
  const old = signal !== 'live'
  return (
    <div className={old ? 'loads old' : 'loads'}>
      <Bar name="CPU" percent={load.cpu} color={level('cpu', load.cpu)} />
      <Bar name="Memory" percent={load.memory} color={level('memory', load.memory)} />
      <Bar name="Disk" percent={load.disk} color={level('disk', load.disk)} />
      {load.seenFrom === 'vm' && <span className="slot">Seen from inside Docker, not the whole machine</span>}
      {old && loadAt && <span className="slot">Load as it was {when(loadAt, now)}</span>}
    </div>
  )
}
