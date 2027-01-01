// A state is always shown by its sign and its word, and its color stands beside them.
import type { ReactNode } from 'react'
import type { ShownState } from '../../server/wall.ts'

const STATES: Record<ShownState, { sign: string; word: string; more?: string }> = {
  'needs-you': { sign: '!', word: 'Needs you' },
  stopped: { sign: '×', word: 'Stopped', more: ': limit or error' },
  done: { sign: '✓', word: 'Done', more: ', waiting for a new command' },
  working: { sign: '▸', word: 'Working' },
  'no-signal': { sign: '?', word: 'No signal' },
}

export const wordOf = (state: ShownState): string => STATES[state].word
export const signOf = (state: ShownState): string => STATES[state].sign
const meaningOf = (state: ShownState): string => STATES[state].word + (STATES[state].more ?? '')

// color: a state, or how full a machine is. The class of the same name sets --c.
export const Sign = ({ sign, color, children }: { sign: string; color: string; children: ReactNode }) =>
  <span className={`st ${color}`}><i aria-hidden="true">{sign}</i>{children}</span>

// bare: the word is there for a screen reader alone, where the place is short.
export const StateWord = ({ state, bare = false }: { state: ShownState; bare?: boolean }) =>
  <Sign sign={signOf(state)} color={state}><span className={bare ? 'unseen' : undefined}>{wordOf(state)}</span></Sign>

export const StateMeaning = ({ state, since }: { state: ShownState; since?: string }) =>
  <Sign sign={signOf(state)} color={state}><span>{meaningOf(state)}{since && `, ${since}`}</span></Sign>
