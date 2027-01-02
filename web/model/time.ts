// The times of the wall. The pages are given ISO 8601, and the server's clock is the one that counts.

// The earlier first.
export const byTime = (a: string, b: string): number => Date.parse(a) - Date.parse(b)

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

// A time ahead is now: a machine's clock can be wrong.
const passed = (since: string, now: string) => Math.max(0, Date.parse(now) - Date.parse(since))
const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`

// How long ago, in one unit, always rounded down: "12 min", "1 h", "2 days".
export function agoInWords(since: string, now: string): string {
  const time = passed(since, now)
  if (time < HOUR) return `${Math.floor(time / MINUTE)} min`
  return time < DAY ? `${Math.floor(time / HOUR)} h` : days(Math.floor(time / DAY))
}

// The same where there is little room: "12m", "1h", "2d".
export const ago = (since: string, now: string): string => agoInWords(since, now).replace(/ (.).*/, '$1')

// When something was: "just now", "12 min ago".
export const when = (at: string, now: string): string =>
  passed(at, now) < MINUTE ? 'just now' : `${agoInWords(at, now)} ago`

// A length of time in two units at most, rounded down.
export function lasting(ms: number): string {
  const time = Math.max(0, ms)
  if (time < HOUR) return `${Math.floor(time / MINUTE)} min`
  const [large, small, unit] = time < DAY
    ? [`${Math.floor(time / HOUR)} h`, Math.floor((time % HOUR) / MINUTE), 'min']
    : [days(Math.floor(time / DAY)), Math.floor((time % DAY) / HOUR), 'h']
  return small ? `${large} ${small} ${unit}` : large
}

// How far the server's clock is ahead of the browser's, which may be wrong by hours. asked: when the
// browser asked, by Date.now(). Counted from the asking, so that an answer that waited out a sleep
// gives no age that is too short.
export const clockAhead = (serverNow: string, asked: number): number => Date.parse(serverNow) - asked

// The server's time at this moment. now: by Date.now(), which goes on while the computer sleeps.
export const serverTime = (ahead: number, now: number): string => new Date(now + ahead).toISOString()

const calendar = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' })

// The date and the time where the reader is: "31 Dec 2026, 22:15". It needs no clock, so a wrong one
// of the browser does no harm.
export const dateAndTime = (at: string): string => calendar.format(new Date(at))

const clock: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' }

// The time of day where the reader is, "21:00", and with the day where that is not today: "4 Jan, 09:05".
export function until(at: string, now: string): string {
  const [then, today] = [new Date(at), new Date(now)]
  return then.toLocaleString('en-GB', then.toDateString() === today.toDateString()
    ? clock : { ...clock, day: 'numeric', month: 'short' })
}

const day: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }

// When something starts again, or did: "14:20" today, "Thu 09:00" within a week, and "1 Feb" else. On the day
// of today's name it is "Sat 9 Jan, 02:13", or it would read as today.
export function again(at: string, now: string): string {
  const [then, today] = [new Date(at), new Date(now)]
  const write = (options: Intl.DateTimeFormatOptions) => then.toLocaleString('en-GB', options)
  const time = write(clock)
  if (then.toDateString() === today.toDateString()) return time
  if (Math.abs(byTime(at, now)) >= 7 * DAY) return write(day)
  return `${write({ weekday: 'short' })} ${then.getDay() === today.getDay() ? `${write(day)}, ` : ''}${time}`
}
