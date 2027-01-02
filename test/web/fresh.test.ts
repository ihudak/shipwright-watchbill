// @vitest-environment jsdom
// An open page follows an update of the server, where that disturbs nobody.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const SECOND = 1000
const MINUTE = 60 * SECOND

let fresh: typeof import('../../web/fresh.ts')
let reload: ReturnType<typeof vi.spyOn>
let answer: () => Promise<Response> // of the server to GET /
let asked: string[]
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const loads = () => reload.mock.calls.length
const pointer = (x: number, y: number) => {
  const move = Object.assign(new Event('pointermove', { bubbles: true }), { screenX: x, screenY: y })
  document.body.dispatchEvent(move)
}
const touch = (type = 'keydown') => document.body.dispatchEvent(new Event(type, { bubbles: true }))
async function update() {
  fresh.heardVersion('one')
  fresh.heardVersion('two')
  await pass(0)
}

// The page as it is after it was loaded: with a module of its own, and what the tab keeps.
async function load() {
  vi.resetModules()
  fresh = await import('../../web/fresh.ts')
  reload = vi.spyOn(fresh.page, 'reload').mockImplementation(() => {})
}

beforeEach(async () => {
  vi.useFakeTimers()
  sessionStorage.clear()
  asked = []
  answer = async () => new Response('<!doctype html>')
  vi.stubGlobal('fetch', (url: string) => { asked.push(url); return answer() })
  await load()
})
afterEach(() => {
  document.body.innerHTML = ''
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('it loads anew when the server has another version, and not before', async () => {
  for (const version of [null, 'one', 'one', null, 'one']) fresh.heardVersion(version)
  await pass(MINUTE)
  expect([loads(), asked]).toEqual([0, []])
  await update()
  expect([loads(), asked]).toEqual([1, ['/']])
  await pass(5 * MINUTE)
  expect(loads()).toBe(1)
})

describe('in use it is', () => {
  test.each(['keydown', 'click', 'wheel', 'touchstart'])('for 5 minutes after the last %s', async (type) => {
    touch(type)
    await pass(3 * MINUTE)
    touch(type)
    await update()
    await pass(5 * MINUTE - 20 * SECOND)
    expect(loads()).toBe(0)
    await pass(40 * SECOND)
    expect(loads()).toBe(1)
  })

  test('also after a move of the pointer, but not where it is parked while the page moves under it', async () => {
    pointer(10, 10)
    pointer(11, 10)
    await update()
    for (let i = 0; i < 14; i++) {
      await pass(20 * SECOND)
      pointer(11, 10) // what a browser sends when something else comes to lie under it
    }
    expect(loads()).toBe(0) // 4 min 40 s
    await pass(40 * SECOND)
    expect(loads()).toBe(1)
  })

  test('not for a pointer that was there when the page came, nor for a focus that stays', async () => {
    document.body.innerHTML = '<main tabindex="-1"><button>One</button></main>'
    document.querySelector('button')!.focus()
    pointer(10, 10)
    await update()
    expect(loads()).toBe(1)
  })

  test.each([
    ['what somebody typed', '<input name="name">', () => { document.querySelector('input')!.value = 'work' }],
    ['what somebody chose', '<input type="radio">', () => { document.querySelector('input')!.checked = true }],
    ['a key that is shown only now', '<div class="once">wbk_</div>', () => {}],
    ['an open panel', '<div role="dialog"></div>', () => {}],
  ])('without an end for %s', async (_, html, doing) => {
    document.body.innerHTML = html
    doing()
    await update()
    await pass(60 * MINUTE)
    expect([loads(), asked]).toEqual([0, []])
    document.body.innerHTML = '<input name="name" value="as it was">'
    await pass(20 * SECOND)
    expect(loads()).toBe(1)
  })
})

test('a page that cannot go on loads anew by the same rules, whatever the version', async () => {
  touch()
  fresh.heardVersion('one')
  fresh.cannotGoOn()
  fresh.heardVersion('one') // an answer that was on its way
  await pass(4 * MINUTE)
  expect(loads()).toBe(0)
  await pass(2 * MINUTE)
  expect(loads()).toBe(1)
})

test('the page that comes then is told that nobody asked for it, once', async () => {
  const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  await load()
  expect(fresh.isLeftAlone()).toBe(false)
  await update()
  expect(loads()).toBe(1)
  await load()
  expect(fresh.isLeftAlone()).toBe(true)
  hidden.mockReturnValue('visible')
  document.dispatchEvent(new Event('visibilitychange'))
  hidden.mockReturnValue('hidden')
  expect(fresh.isLeftAlone()).toBe(false) // somebody has looked
  await load()
  expect(fresh.isLeftAlone()).toBe(false)
})

test('at most once in 10 minutes, whatever the server says', async () => {
  await update()
  expect(loads()).toBe(1)
  await load()
  await pass(MINUTE)
  await update()
  await pass(8 * MINUTE)
  expect(loads()).toBe(0)
  await pass(2 * MINUTE)
  expect(loads()).toBe(1)
})

test('where the tab cannot keep when that was, it does not load by itself', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('not allowed') })
  await update()
  await pass(60 * MINUTE)
  expect(loads()).toBe(0)
})

test('it never loads into a server that is down', async () => {
  answer = async () => { throw new TypeError('Failed to fetch') }
  await update()
  answer = async () => new Response('Bad gateway', { status: 502 })
  await pass(20 * MINUTE)
  expect(loads()).toBe(0)
  expect(asked.length).toBeGreaterThan(10)
  // And nobody is disturbed who came back while it asked.
  answer = async () => { touch(); return new Response('<!doctype html>') }
  await pass(20 * SECOND)
  expect(loads()).toBe(0)
  answer = async () => new Response('<!doctype html>')
  await pass(6 * MINUTE)
  expect(loads()).toBe(1)
})

test('where the server is back at the version of the page, it stays', async () => {
  touch()
  for (const version of ['one', 'two', 'one']) fresh.heardVersion(version)
  await pass(60 * MINUTE)
  expect(loads()).toBe(0)
})
