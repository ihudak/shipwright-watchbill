// How full the context of one's own sessions is: what an agent can still keep in mind before Claude has to
// make it shorter.
import type { Details } from '../../contract/report.ts'
import type { WallSession } from '../../server/wall.ts'
import { byTime } from './time.ts'

// From here on a person may want to decide on it, and not leave it to Claude.
export const DECIDE_FROM = 80

// The steps of the status line, by the number that is shown.
export function contextStep(percent: number): 'low' | 'some' | 'much' | 'full' {
  const shown = Math.floor(percent)
  return shown < 20 ? 'low' : shown < 70 ? 'some' : shown < 90 ? 'much' : 'full'
}

const isOld = (s: WallSession): boolean => s.state === 'no-signal'

// The fullest first, and those without a signal last: what they said is old. silent: how many sessions do not
// say it. One that crashed has no context any more.
export function byContext(sessions: WallSession[]): { ranked: WallSession[]; silent: number } {
  const own = sessions.filter(s => s.mine && !(s.state === 'stopped' && s.canDismiss))
  const ranked = own.filter(s => s.details?.contextPercent !== undefined)
  const percent = (s: WallSession) => s.details!.contextPercent!
  return {
    ranked: ranked.sort((a, b) => Number(isOld(a)) - Number(isOld(b)) || percent(b) - percent(a) || byTime(a.startedAt, b.startedAt) || a.id.localeCompare(b.id)),
    silent: own.length - ranked.length,
  }
}

// How many of them are so full that their person decides now, or soon will.
export const nearlyFull = (sessions: WallSession[]): number =>
  byContext(sessions).ranked.filter(s => !isOld(s) && s.details!.contextPercent! >= DECIDE_FROM).length

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
export const short = (n: number): string => compact.format(n).replace('K', 'k') // 610k, 1M

// "384k of 400k": what stands in the context, and of how much. Claude Code's percentage is one of the size near
// which Claude compacts, and in older versions of the model's whole context: so no tokens are worked out from
// it, and where nobody says which size counts, the tokens stand alone.
export function usedOf({ tokensIn, contextWindow, compactAt, autoCompact }: Details): string | undefined {
  if (tokensIn === undefined) return
  const size = autoCompact === false ? contextWindow : compactAt
  return size ? `${short(tokensIn)} of ${short(size)}` : short(tokensIn)
}

// What happens when it is full, where that is known.
export function compacting({ compactAt, autoCompact }: Details): string | undefined {
  if (autoCompact === false) return 'Claude does not compact by itself here'
  return compactAt ? `Claude compacts at ${short(compactAt)}` : undefined
}
