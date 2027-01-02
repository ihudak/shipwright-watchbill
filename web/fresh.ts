// An open page outlives an update of the server, and is then older than what it is told. It loads anew by
// itself as soon as that disturbs nobody. The page that is open now decides what the next update does.

export const page = { reload: () => location.reload() } // an object, so that a test can stand in

const MINUTE = 60_000
const IN_USE = 5 * MINUTE // after the last key, click, or move of the pointer
const ONCE_IN = 10 * MINUTE // whatever a server says, or a page that fails each time
const AGAIN = 15_000
const LOADED = 'watchbill-loaded-anew' // when this tab did it last
const BY_ITSELF = 'watchbill-by-itself' // told to the page that comes then, and to no other

let first: string | undefined // the version that the server had when the page was loaded
let broken = false
let waiting: ReturnType<typeof setInterval> | undefined
let asking = false
let touched = -Infinity
let pointer: string | undefined // where it is on the screen

let alone = tookMark() && document.visibilityState === 'hidden'
document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'hidden') alone = false })
// Whether this page has loaded itself, and nobody has looked at it since.
export const isLeftAlone = (): boolean => alone

const touch = () => { touched = Date.now() }
for (const type of ['keydown', 'click', 'wheel', 'touchstart'])
  document.addEventListener(type, touch, { capture: true, passive: true })
// A browser also tells of a move where the pointer rests and the page moves under it, or has just come.
document.addEventListener('pointermove', ({ screenX, screenY }) => {
  const at = `${screenX} ${screenY}`
  if (pointer !== undefined && at !== pointer) touch()
  pointer = at
}, { capture: true, passive: true })

// version: what an answer of the server says, if it says one.
export function heardVersion(version: string | null): void {
  if (version === null) return
  first ??= version
  if (version !== first) wait()
  else if (!broken) stopWaiting() // it went back
}

// The page cannot be drawn. Loading it anew helps where it is older than the server.
export function cannotGoOn(): void {
  broken = true
  wait()
}

function wait(): void {
  if (waiting) return
  waiting = setInterval(tryIt, AGAIN)
  void tryIt()
}

function stopWaiting(): void {
  clearInterval(waiting)
  waiting = undefined
}

async function tryIt(): Promise<void> {
  if (asking || isInUse() || !isTime()) return
  asking = true
  const up = await isUp()
  asking = false
  // Meanwhile somebody can have come back, or the server have gone back to the version of this page.
  if (!up || !waiting || isInUse() || !note()) return
  stopWaiting()
  page.reload()
}

// What would be lost holds it without an end: what somebody typed or chose, and a key or a link that is shown
// only once. So does an open panel or a question.
function isInUse(): boolean {
  if (Date.now() - touched < IN_USE || document.querySelector('.once, [role=dialog]')) return true
  return [...document.querySelectorAll('input')]
    .some(input => input.value !== input.defaultValue || input.checked !== input.defaultChecked)
}

// Or the tab would show the browser's own page about a server that is away, and stay there.
async function isUp(): Promise<boolean> {
  try {
    const answer = await fetch('/', { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
    await answer.text() // the whole of it
    return answer.ok
  } catch {
    return false
  }
}

function isTime(): boolean {
  try {
    return Math.abs(Date.now() - Number(sessionStorage.getItem(LOADED))) >= ONCE_IN
  } catch {
    return false
  }
}

function tookMark(): boolean {
  try {
    const there = sessionStorage.getItem(BY_ITSELF) !== null
    sessionStorage.removeItem(BY_ITSELF)
    return there
  } catch {
    return false
  }
}

// Where the tab cannot keep it, nothing would hold it back the next time.
function note(): boolean {
  try {
    sessionStorage.setItem(LOADED, String(Date.now()))
    sessionStorage.setItem(BY_ITSELF, '1')
    return true
  } catch {
    return false
  }
}
