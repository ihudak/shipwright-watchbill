// Asks the server, and keeps what it says up to date.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Person } from '../server/people.ts'
import type { Wall } from '../server/wall.ts'
import { heardVersion, isLeftAlone } from './fresh.ts'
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

// path: without /api/v1. Who is not signed in lands on the page for that. unseen: a page asks by itself while
// nobody looks at it. That does not prolong the sign-in, and where it has ended, the page stays as it is. What a
// page asks that has loaded itself anew prolongs nothing either, but it has nothing to keep yet.
export async function call<T>(method: string, path: string, body?: object, unseen = false): Promise<T> {
  let res: Response
  let answer: unknown
  try {
    res = await fetch(`/api/v1${path}`, {
      method, signal: AbortSignal.timeout(PATIENCE),
      headers: { ...(body && { 'content-type': 'application/json' }), ...((unseen || isLeftAlone()) && { 'x-watchbill-unseen': '1' }) },
      ...(body && { body: JSON.stringify(body) }),
    })
    answer = await res.json()
    heardVersion(res.headers.get('x-watchbill-version'))
  } catch {
    // Also what a proxy says in place of the server, which is no JSON.
    throw new ApiError(0, 'The server does not answer')
  }
  if (res.ok) return answer as T
  if (res.status === 401 && !unseen) go('/signin', { replace: true })
  const { error, field } = answer as { error?: string; field?: string }
  throw new ApiError(res.status, error ?? 'Something went wrong', field)
}

const isSignedOut = (error: unknown) => error instanceof ApiError && error.status === 401

// No answer, or one that says nothing about the question. Asking again can help.
export const isAway = (error: ApiError): boolean => error.status === 0 || error.status >= 500

type Answer<T> = { data?: T; offline: boolean; error?: ApiError }

// What the server says, asked for until it says it. error: what it says against it, which asking again
// would not change. set: for what the page itself changed. ask has to stay the same function.
export function useAnswer<T>(ask: () => Promise<T>): Answer<T> & { set: (data: T) => void } {
  const [answer, setAnswer] = useState<Answer<T>>({ offline: false })
  useEffect(() => {
    let ended = false
    let timer: ReturnType<typeof setTimeout>
    async function tryIt() {
      try {
        const data = await ask()
        if (!ended) setAnswer({ data, offline: false })
      } catch (e) {
        const error = e as ApiError
        if (ended || isSignedOut(error)) return
        if (!isAway(error)) return setAnswer({ error, offline: false })
        setAnswer({ offline: true })
        timer = setTimeout(retry, AGAIN)
      }
    }
    // A hidden page asks for nothing.
    function retry() {
      if (document.visibilityState === 'hidden') timer = setTimeout(retry, AGAIN)
      else void tryIt()
    }
    void tryIt()
    return () => {
      ended = true
      clearTimeout(timer)
    }
  }, [ask])
  return { ...answer, set: useCallback((data: T) => setAnswer({ data, offline: false }), []) }
}

// The person who is signed in.
export const askMe = (unseen = false) => call<Me>('GET', '/me', undefined, unseen)

// What stands around a page and asks again whenever the page does. So one stream does for both.
const around = new Set<(unseen: boolean) => void>()

// The person who is signed in, for the frame. Their role can change at any time. The view stays the one
// that is open here, and the list beside it, also where another tab has chosen another. Where asking again fails, what is known
// stays, and the page says what is wrong.
export function useMe(): Answer<Me> & { set: (me: Me) => void } {
  const { set, ...answer } = useAnswer(askMe)
  const known = useRef(answer.data)
  useEffect(() => { known.current = answer.data })
  useEffect(() => {
    let last = 0
    async function again(unseen: boolean) {
      const n = ++last
      const me = await askMe(unseen).catch(() => undefined)
      if (me && known.current && n === last) set({ ...me, view: known.current.view, list: known.current.list })
    }
    around.add(again)
    return () => {
      last = 0 // an answer that is still on its way comes too late
      around.delete(again)
    }
  }, [set])
  return { ...answer, set }
}

// setup: the server has no admin yet. The others: whether signing in with them is set up.
export type Start = { setup: boolean; google: boolean; microsoft: boolean }
export const askStart = () => call<Start>('GET', '/start')

type Known<T> = { data?: T; error?: ApiError; signedOut?: true } // signedOut: found by a page that nobody looks at

const SAFETY = 60_000 // how soon to ask again while the stream is up, in case it lost a change
const SILENCE = 60_000 // a stream that says nothing for this long is dead, though it may look open

// What the server said last, asked for again whenever it tells of a change. error: why the last try to
// ask failed. reload: asks at once, and resolves when the answer is there, good or not. ask has to stay
// the same function. A hidden page holds no stream and asks for nothing, unless unseen says how soon to ask
// there too; ask is then told that nobody looks. Each use holds a stream, of which a browser has few: one for a page.
export function useLive<T>(ask: (unseen: boolean) => Promise<T>, unseen?: number): Known<T> & { reload: () => Promise<void> } {
  const [known, setKnown] = useState<Known<T>>({})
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
        asking = askAll()
      }
      return asking
    }

    async function askAll() {
      let failed = false
      do {
        again = false
        const alone = hidden()
        for (const other of around) other(alone)
        try {
          const data = await ask(alone)
          failed = false
          if (!ended) setKnown({ data })
        } catch (error) {
          failed = true
          if (!ended) setKnown(last => ({ ...last, ...(isSignedOut(error) ? { signedOut: true } : { error: error as ApiError }) }))
        }
      } while (again && !ended && !hidden())
      asking = undefined
      if (ended) return
      if (hidden()) rest()
      else next = setTimeout(onTime, failed || down ? AGAIN : SAFETY)
    }

    function rest() {
      clearTimeout(next)
      if (unseen) next = setTimeout(() => { asking ??= askAll() }, unseen)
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

    const onVisibility = () => {
      if (!hidden()) return start()
      stop()
      rest()
    }
    const onOnline = () => void load.current()
    document.addEventListener('visibilitychange', onVisibility)
    addEventListener('online', onOnline)
    if (hidden()) rest()
    else start()
    return () => {
      ended = true
      stop()
      document.removeEventListener('visibilitychange', onVisibility)
      removeEventListener('online', onOnline)
    }
  }, [ask, unseen])

  return { ...known, reload: useCallback(() => load.current(), []) }
}

// How soon a wall that nobody sees asks again: the title of its tab warns too.
const UNSEEN = 5 * 60_000

async function askWall(unseen: boolean) {
  const asked = Date.now()
  const wall = await call<Wall>('GET', '/wall', undefined, unseen)
  return { wall, ahead: clockAhead(wall.now, asked) }
}

// ahead: of this browser's clock, see clockAhead. offline: the last try to ask failed.
export function useWall() {
  const { data, error, signedOut = false, reload } = useLive(askWall, UNSEEN)
  return { wall: data?.wall, ahead: data?.ahead ?? 0, offline: error !== undefined, signedOut, reload }
}
