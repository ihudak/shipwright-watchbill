// An open page outlives an update of the server, and is then older than what it is told. It loads anew by
// itself as soon as that disturbs nobody.

export const page = { reload: () => location.reload() } // an object, so that a test can stand in

let first: string | undefined // the version that the server had when the page was loaded
let waiting: ReturnType<typeof setInterval> | undefined
let pointer = false

document.addEventListener('pointerover', () => { pointer = true })
document.documentElement.addEventListener('pointerleave', () => { pointer = false })

// version: what an answer of the server says, if it says one.
export function heardVersion(version: string | null): void {
  if (version === null) return
  first ??= version
  if (version === first) stopWaiting() // it went back
  else if (!waiting) {
    waiting = setInterval(tryIt, 5000)
    tryIt()
  }
}

function tryIt(): void {
  if (isInUse()) return
  stopWaiting()
  page.reload()
}

function stopWaiting(): void {
  clearInterval(waiting)
  waiting = undefined
}

// Somebody has the pointer or the focus in it. And what would be lost stays, also while they look at another
// window: what they typed or chose, and a key or a link that is shown only once.
function isInUse(): boolean {
  const at = document.activeElement
  if (pointer || (document.hasFocus() && at !== null && at !== document.body)) return true
  return document.querySelector('.once') !== null || [...document.querySelectorAll('input')]
    .some(input => input.value !== input.defaultValue || input.checked !== input.defaultChecked)
}
