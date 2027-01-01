// "1 session", "2 sessions"
export const many = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`

// "a, b and c"
const list = new Intl.ListFormat('en-GB')
export const listed = (words: string[]): string => list.format(words)
