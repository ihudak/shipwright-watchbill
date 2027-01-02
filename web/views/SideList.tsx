// What stands beside the wall: where to go next, or whose context is the fullest. Its person chooses.
import { useEffect, useRef, useState } from 'react'
import type { List } from '../../server/people.ts'
import type { WallSession } from '../../server/wall.ts'
import { byContext, nearlyFull } from '../model/context.ts'
import { goHereNext } from '../model/next.ts'
import { ContextTile, keyOf, NextTile, type ViewProps } from './SessionTile.tsx'
import { many } from './words.ts'

const LISTS: [List, string][] = [['next', 'Go here next'], ['context', 'Context']]

// wide: as the larger part of a view.
export function SideList({ wide = false, ...p }: ViewProps & { wide?: boolean }) {
  // A team's server is not told how full the context is: there is one list, and no choice.
  const told = p.wall.sessions.some(s => s.mine && s.details)
  const list = told ? p.list : 'next'
  const full = nearlyFull(p.wall.sessions)
  const section = useRef<HTMLElement>(null)
  const { sought, found } = p
  useEffect(() => {
    if (!sought || list !== 'context') return
    section.current!.querySelector<HTMLElement>(`button.${sought}`)?.focus() // which also brings it in sight
    found()
  }, [sought, list, found])
  const more = (n: number | string) => `, ${n} nearly full`
  return (
    <div className={wide ? 'side wide' : 'side'}>
      {told && (
        <div className="seg" role="group" aria-label="List">
          {LISTS.map(([name, words]) => (
            // The style keeps the room for what it can say at most.
            <button key={name} type="button" aria-pressed={name === list} onClick={() => p.choose(name)}
              data-most={name === 'context' ? words + more(88) : undefined}>
              {words}{name === 'context' && full > 0 && more(full)}
            </button>
          ))}
        </div>
      )}
      <section ref={section} aria-label={LISTS.find(([name]) => name === list)![1]}>
        <h2 className={told || wide ? 'unseen' : undefined}>{LISTS.find(([name]) => name === list)![1]}</h2>
        {list === 'next' ? <GoHereNext {...p} wide={wide} /> : <FullestContext {...p} />}
      </section>
    </div>
  )
}

function GoHereNext({ wide, ...p }: ViewProps & { wide: boolean }) {
  const next = goHereNext(p.wall.sessions)
  return (
    <>
      <div className="q">{next.map(s => <NextTile key={keyOf(s)} s={s} wide={wide} {...p} />)}</div>
      {!next.length && <p className="note">No session waits for you.</p>}
    </>
  )
}

function FullestContext(p: ViewProps) {
  const { ranked, silent, later } = byContext(p.wall.sessions, p.early, p.unsized)
  const { order, ...watch } = useStill(ranked, p.sought !== undefined)
  return (
    <>
      <div className="q" {...watch}>{order.map(s => <ContextTile key={keyOf(s)} s={s} {...p} />)}</div>
      {silent + later > 0 && (
        <p className="note">
          {[
            silent > 0 && `${many(silent, 'session')} ${silent === 1 ? 'tells no context: it needs' : 'tell no context: they need'} Shipwright's status line.`,
            later > 0 && `${many(later, 'session')} ${later === 1 ? 'tells it with its' : 'tell it with their'} next answer.`,
          ].filter(Boolean).join(' ')}
        </p>
      )}
    </>
  )
}

const HOLD = 5000

// The order of a list that follows numbers. It stays while the pointer is in the list, and for 5 seconds
// after a key or a click there, so that nothing moves away from under a hand: what goes leaves, and what
// comes stands last. A focus alone does not hold it, since it stays for hours where somebody clicked. It
// goes with its entry. anew: somebody asks for it, and nothing holds.
function useStill(ranked: WallSession[], anew: boolean) {
  const [pointer, setPointer] = useState(false)
  const [touched, setTouched] = useState(0) // how many times, while the last one counts
  const last = useRef<string[]>([])
  const byKey = new Map(ranked.map(s => [keyOf(s), s]))
  const kept = !anew && (pointer || touched) ? last.current.flatMap(key => byKey.get(key) ?? []) : []
  const order = [...kept, ...ranked.filter(s => !kept.includes(s))]
  useEffect(() => { last.current = order.map(keyOf) })
  useEffect(() => {
    if (!touched) return
    const timer = setTimeout(() => setTouched(0), HOLD)
    return () => clearTimeout(timer)
  }, [touched])
  const touch = () => setTouched(n => n + 1)
  return {
    order, onPointerEnter: () => setPointer(true), onPointerLeave: () => setPointer(false),
    onClick: touch, onKeyDown: touch, onKeyUp: touch,
  }
}
