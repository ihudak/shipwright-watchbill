// How full a machine is, and whether it can take more.
import { level } from '../../contract/load.ts'
import type { WallMachine } from '../../server/wall.ts'
import { freeOf } from '../model/size.ts'
import { when } from '../model/time.ts'
import { Sign } from './State.tsx'
import { many } from './words.ts'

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
  return <span className="verdict" title={m.verdict.text}><Sign sign={sign} color={colorOf(m)}><span>{m.verdict.text}</span></Sign></span>
}

// The number is cut and not rounded: 89.6 is not red yet, and must not read as 90.
// amount: how much of it there is, or is free.
type BarProps = { name: string; percent: number; color: string; amount?: string | false }
export function Bar({ name, percent, color, amount }: BarProps) {
  const whole = `${Math.floor(percent)}%`
  return (
    <div className={`load ${color}`}>
      <span>{name}</span><span className="track"><u style={{ width: whole }} /></span><span className="percent">{whole}</span>
      {amount && <span className="amount">{amount}</span>}
    </div>
  )
}

// The load of a machine that is not heard of is an old one. A size that is not known, or is given as
// nothing, is not said.
export function Loads({ machine, now }: { machine: WallMachine; now: string }) {
  const { load, loadAt, loadOf, signal } = machine
  if (!load || !loadOf) return null
  const { cores, memoryBytes, diskBytes } = loadOf
  const old = signal !== 'live'
  return (
    <div className={old ? 'loads old' : 'loads'}>
      <Bar name="CPU" percent={load.cpu} color={level('cpu', load.cpu)} amount={cores > 0 && many(cores, 'core')} />
      <Bar name="Memory" percent={load.memory} color={level('memory', load.memory)}
        amount={memoryBytes > 0 && freeOf(memoryBytes, load.memory)} />
      <Bar name="Disk" percent={load.disk} color={level('disk', load.disk)}
        amount={!!diskBytes && freeOf(diskBytes, load.disk)} />
      {load.seenFrom === 'vm' && <span className="slot">Seen from inside Docker, not the whole machine</span>}
      {old && loadAt && <span className="slot">Load as it was {when(loadAt, now)}</span>}
    </div>
  )
}
