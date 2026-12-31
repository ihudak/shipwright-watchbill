// The times of the wall. The pages are given ISO 8601, and the server's clock is the one that counts.

// The earlier first.
export const byTime = (a: string, b: string): number => Date.parse(a) - Date.parse(b)

// How long ago, in one unit, always rounded down.
export function ago(since: string, now: string): string {
  const minutes = Math.max(0, Math.floor((Date.parse(now) - Date.parse(since)) / 60_000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`
}
