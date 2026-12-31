// Asks the server, and keeps the wall up to date.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Person } from '../server/people.ts'
import type { Wall } from '../server/wall.ts'
import { clockAhead } from './model/time.ts'
import { go } from './router.tsx'

export type Me = Person & { team: boolean; ways: string[] }

export const AGAIN = 15_000 // how soon to ask again where nothing tells of a change
const PATIENCE = 10_000 // how long an answer may take

// status: 0 where no answer came. field: the input field that the message belongs to.
export class ApiError extends Error {
  status: number
  field: string | undefined

  constructor(status: number, message: string, field?: string) {
    super(message)
    this.status = status
    this.field = field
  }
}

// path: without /api/v1. Who is not signed in lands on the page for that.
export async function call<T>(method: string, path: string, body?: object): Promise<T> {
  let res: Response
  let answer: unknown
  try {
    res = await fetch(`/api/v1${path}`, {
      method, signal: AbortSignal.timeout(PATIENCE),
      ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    })
    answer = await res.json()
  } catch {
    // Also what a proxy says in place of the server, which is no JSON.
    throw new ApiError(0, 'The server does not answer')
  }
  if (res.ok) return answer as T
  if (res.status === 401) go('/signin', { replace: true })
  const { error, field } = answer as { error?: string; field?: string }
  throw new ApiError(res.status, error ?? 'Something went wrong', field)
}

const isSignedOut = (error: unknown) => error instanceof ApiError && error.status === 401

// The person who is signed in, once the server has said who. set: for what the page itself changed.
export function useMe(): { me?: Me; offline: boolean; set: (me: Me) => void } {
  const [me, set] = useState<Me>()
  const [offline, setOffline] = useState(false)
  useEffect(() => {
    let ended = false
    let timer: ReturnType<typeof setTimeout>
    async function ask() {
      try {
        const answer = await call<Me>('GET', '/me')
        if (ended) return
        set(answer)
        setOffline(false)
      } catch (error) {
        if (ended || isSignedOut(error)) return
        setOffline(true)
        timer = setTimeout(retry, AGAIN)
      }
    }
    // A hidden page asks for nothing.
    function retry() {
      if (document.visibilityState === 'hidden') timer = setTimeout(retry, AGAIN)
      else void ask()
    }
    void ask()
    return () => {
      ended = true
      clearTimeout(timer)
    }
  }, [])
  return { me, offline, set }
}

type Known = { wall?: Wall; ahead: number; offline: boolean }

const SAFETY = 60_000 // how soon to ask again while the stream is up, in case it lost a change
const SILENCE = 60_000 // a stream that says nothing for this long is dead, though it may look open

// The wall as the server said it last. ahead: of this browser's clock, see clockAhead. offline: the
// last try to ask failed. reload: asks at once, and resolves when the answer is there, good or not.
// A hidden page holds no stream and asks for nothing.
export function useWall(): Known & { reload: () => Promise<void> } {
  const [known, setKnown] = useState<Known>({ ahead: 0, offline: false })
  const load = useRef(async () => {})

  useEffect(() => {
    let ended = false
    let asking: Promise<void> | undefined
    let again = false // something changed while an answer was on its way
    let next: ReturnType<typeof setTimeout> | undefined
    let silence: ReturnType<typeof setTimeout> | undefined
    let stream: EventSource | undefined
    let down = false // no stream tells of changes
    let full = false
    const hidden = () => document.visibilityState === 'hidden'

    load.current = () => {
      if (ended || hidden()) return Promise.resolve()
      if (asking) again = true
      else {
        clearTimeout(next)
        asking = ask()
      }
      return asking
    }

    async function ask() {
      let failed = false
      do {
        again = false
        const asked = Date.now()
        try {
          const wall = await call<Wall>('GET', '/wall')
          failed = false
          if (!ended) setKnown({ wall, ahead: clockAhead(wall.now, asked), offline: false })
        } catch (error) {
          failed = true
          if (!ended && !isSignedOut(error)) setKnown(last => ({ ...last, offline: true }))
        }
      } while (again && !ended && !hidden())
      asking = undefined
      if (!ended && !hidden()) next = setTimeout(onTime, failed || down ? AGAIN : SAFETY)
    }

    function onTime() {
      load.current()
      // The browser tries again by itself, but not after an answer such as a proxy's 502.
      if (!full && stream?.readyState === EventSource.CLOSED) listen()
    }

    // The server says something every 25 seconds. Where nothing comes, the stream is opened anew.
    function heard() {
      clearTimeout(silence)
      silence = setTimeout(() => {
        down = true
        listen()
        load.current()
      }, SILENCE)
    }

    function listen() {
      stream?.close()
      stream = new EventSource('/api/v1/events')
      stream.addEventListener('open', () => {
        down = false
        heard()
        load.current() // for what changed before it was open
      })
      stream.addEventListener('beat', heard)
      stream.addEventListener('change', () => {
        heard()
        load.current()
      })
      // Too many pages of this person are open. Another try would only push out the next one.
      stream.addEventListener('full', () => {
        full = true
        down = true
        clearTimeout(silence)
        stream!.close()
        load.current()
      })
      stream.addEventListener('error', () => {
        if (down) return
        down = true
        load.current()
      })
      heard()
    }

    function start() {
      down = full
      load.current()
      if (!full) listen()
    }

    function stop() {
      clearTimeout(next)
      clearTimeout(silence)
      stream?.close()
    }

    const onVisibility = () => hidden() ? stop() : start()
    const onOnline = () => void load.current()
    document.addEventListener('visibilitychange', onVisibility)
    addEventListener('online', onOnline)
    if (!hidden()) start()
    return () => {
      ended = true
      stop()
      document.removeEventListener('visibilitychange', onVisibility)
      removeEventListener('online', onOnline)
    }
  }, [])

  return { ...known, reload: useCallback(() => load.current(), []) }
}
