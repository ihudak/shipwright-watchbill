// Asks the server, and keeps the wall up to date.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Person } from '../server/people.ts'
import type { Wall } from '../server/wall.ts'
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
        timer = setTimeout(ask, AGAIN)
      }
    }
    void ask()
    return () => {
      ended = true
      clearTimeout(timer)
    }
  }, [])
  return { me, offline, set }
}

type Known = { wall?: Wall; came: number; offline: boolean }

// The wall as the server said it last. came: when that was, by performance.now(). offline: the last
// try to ask failed. reload: asks at once.
export function useWall(): Known & { reload: () => void } {
  const [known, setKnown] = useState<Known>({ came: 0, offline: false })
  const load = useRef(() => {})

  useEffect(() => {
    let ended = false
    let asking = false
    let again = false // something changed while an answer was on its way
    let timer: ReturnType<typeof setInterval> | undefined
    let stream: EventSource
    let full = false

    load.current = async () => {
      if (asking) {
        again = true
        return
      }
      asking = true
      do {
        again = false
        try {
          const wall = await call<Wall>('GET', '/wall')
          if (!ended) setKnown({ wall, came: performance.now(), offline: false })
        } catch (error) {
          if (!ended && !isSignedOut(error)) setKnown(last => ({ ...last, offline: true }))
        }
      } while (again && !ended)
      asking = false
    }

    // While no stream tells of changes.
    function askOnAndOn() {
      if (timer) return
      load.current()
      timer = setInterval(() => {
        load.current()
        // The browser tries again by itself, but not after an answer such as a proxy's 502.
        if (!full && stream.readyState === EventSource.CLOSED) listen()
      }, AGAIN)
    }

    function listen() {
      stream = new EventSource('/api/v1/events')
      stream.addEventListener('open', () => {
        clearInterval(timer)
        timer = undefined
        load.current() // for what changed before it was open
      })
      stream.addEventListener('change', () => load.current())
      // Too many pages of this person are open. Another try would only push out the next one.
      stream.addEventListener('full', () => {
        full = true
        stream.close()
        askOnAndOn()
      })
      stream.addEventListener('error', askOnAndOn)
    }

    load.current()
    listen()
    return () => {
      ended = true
      clearInterval(timer)
      stream.close()
    }
  }, [])

  return { ...known, reload: useCallback(() => load.current(), []) }
}
