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
// Claude Code draws a status line in a terminal alone in which somebody can sit, and that says all of this.
const hasLine = (s: WallSession): boolean => s.kind !== 'background'
// Its status line is there, and has no answer yet to say anything of the context by: a new session, or one that
// was just compacted, which can rest like that for hours.
const saysLater = (s: WallSession): boolean =>
  hasLine(s) && (!!s.details?.model || !!s.details?.contextWindow) && !s.details.tokensIn
const hasCrashed = (s: WallSession): boolean => s.state === 'stopped' && s.canDismiss

// The fullest first, but before them those that Claude compacts too early, and those without a signal last:
// what they said is old. Those of which something is said of the size belong to it too, also where they do not
// say how full they are. silent: how many do not, for want of a status line, and later: how many say it with
// their next answer. One that crashed has no context any more.
export function byContext(
  sessions: WallSession[], early: Warnings = new Map(), unsized: ReadonlySet<WallSession> = new Set(),
): { ranked: WallSession[]; silent: number; later: number } {
  const own = sessions.filter(s => s.mine && !hasCrashed(s))
  const tells = (s: WallSession) => s.details?.contextPercent !== undefined
  const ranked = own.filter(s => tells(s) || early.has(s) || unsized.has(s))
  const percent = (s: WallSession) => s.details!.contextPercent ?? -1
  return {
    ranked: ranked.sort((a, b) => Number(isOld(a)) - Number(isOld(b)) || Number(early.has(b)) - Number(early.has(a))
      || percent(b) - percent(a) || byTime(a.startedAt, b.startedAt) || a.id.localeCompare(b.id)),
    silent: own.filter(s => hasLine(s) && !tells(s) && !saysLater(s)).length,
    later: own.filter(s => !tells(s) && saysLater(s)).length,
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
  return compactAt ? `Claude compacts near ${short(compactAt)}` : undefined
}

// That Claude compacts a session too early: near at, where its person wants it near want. why: who says so.
export type Early = { at: number; want: number; why: 'wish' | 'set' | 'others' }
export type Warnings = ReadonlyMap<WallSession, Early>

const WHY: Record<Early['why'], (size: string) => string> = {
  wish: size => `you want ${size}`, set: size => `${size} is set`, others: size => `others of yours near ${size}`,
}
export const inWordsOf = ({ at, want, why }: Early): string => `Claude compacts near ${short(at)}, and ${WHY[why](short(want))}`

// A tenth less is as good as the same, since the size is measured.
export const isEnough = (size: number, want: number): boolean => size >= want * 0.9
const STEP = 10_000

// The sessions that forget earlier than their person wants, so that somebody sees it before the first
// compaction. wish: the size in their profile, which alone counts where there is one. Without it, the size
// that is set for a session where another is in force, or what Claude leaves to another session of theirs with
// a model of the same size: who has the same everywhere is not warned, and a forgotten one stands out. Of a
// session without a signal nobody knows whether it still runs. What it said of its size counts for the others.
export function earlyOf(sessions: WallSession[], wish?: number | null): Warnings {
  const own = sessions.filter(s => s.mine && s.details?.compactAt && s.details.autoCompact !== false)
  const most = new Map<number, number>() // by the size of the model's context
  for (const { details: d } of own) if (d!.contextWindow)
    most.set(d!.contextWindow, Math.max(d!.compactAt!, most.get(d!.contextWindow) ?? 0))

  return new Map(own.filter(s => !isOld(s) && !hasCrashed(s)).flatMap((s): [WallSession, Early][] => {
    const { compactAt: at, compactSet, contextWindow: window } = s.details as { compactAt: number } & Details
    // No model can have more than all of its context.
    const below = (size: number | undefined, why: Early['why']): Early | undefined => {
      const want = Math.min(size ?? 0, window || Infinity)
      return isEnough(at, want) ? undefined : { at, want, why }
    }
    const others = Math.round((most.get(window ?? 0) ?? 0) / STEP) * STEP // one that a person would set
    const early = wish ? below(wish, 'wish') : below(compactSet, 'set') ?? below(others, 'others')
    return early ? [[s, early]] : []
  }))
}

const ANSWERED = 2 * 60_000 // a session this old has had its first answer

// unsized: the sessions of which nobody says at which size Claude compacts them. The status line says it, and
// stands in the same settings as the size: so where somebody forgot the one, the other is missing too.
// later: those that say it with their next answer. Both only where another session of this person says it, or
// will, or nobody would know of it anyway.
export function sizesOf(sessions: WallSession[], now: string): { unsized: ReadonlySet<WallSession>; later: ReadonlySet<WallSession> } {
  const own = sessions.filter(s => s.mine && s.details)
  const says = (s: WallSession) => compacting(s.details!) !== undefined
  const open = own.some(s => says(s) || saysLater(s)) ? own.filter(s => hasLine(s) && !says(s) && !isOld(s) && !hasCrashed(s)) : []
  return {
    unsized: new Set(open.filter(s => !saysLater(s) && byTime(now, s.startedAt) >= ANSWERED)),
    later: new Set(open.filter(saysLater)),
  }
}
export const UNSIZED = 'Size of compaction not known'

const RESTS_FROM = 200_000

// Whether Claude compacts it after an hour in which nobody writes, whatever size is set. By the documentation
// that is so in sessions in which somebody sits, and not where Claude does not compact by itself. One that
// waits for its usage limit to end rests too.
export function rests({ mine, state, reason, canDismiss, kind, details: d }: WallSession): boolean {
  const waits = state === 'done' || state === 'needs-you' || (state === 'stopped' && reason === 'Usage limit' && !canDismiss)
  return mine && waits && kind !== 'background' && d?.autoCompact !== false && (d?.tokensIn ?? 0) >= RESTS_FROM
}

const [LEAST, MOST] = [100_000, 100_000_000] // Claude takes none that is smaller
export const SIZE_RULE = 'Write a number of tokens from 100k to 100M, such as 1M, 400k or 1000000'

// A size as a person types it: "1M", "400k", "1,000,000". null: nothing. undefined: no such size. A comma is one
// between thousands: who means 1.5M by "1,5M" is asked, and gets no 15M.
export function sizeFrom(text: string): number | null | undefined {
  const plain = text.replace(/\s/g, '').toLowerCase()
  if (!plain) return null
  const [, number, unit] = /^((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)([km]?)$/.exec(plain) ?? []
  if (number === undefined) return
  const size = Math.round(Number(number.replaceAll(',', '')) * { '': 1, k: 1000, m: 1_000_000 }[unit as '' | 'k' | 'm'] * 1000) / 1000
  return Number.isInteger(size) && size >= LEAST && size <= MOST ? size : undefined
}

// So that it reads as the same again.
export function sizeText(size: number | null): string {
  if (size === null) return ''
  return sizeFrom(short(size)) === size ? short(size) : String(size)
}
