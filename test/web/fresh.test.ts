// @vitest-environment jsdom
// An open page follows an update of the server, where that disturbs nobody.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

let fresh: typeof import('../../web/fresh.ts')
let reload: ReturnType<typeof vi.spyOn>
const pointer = (type: string) => document.documentElement.dispatchEvent(new Event(type, { bubbles: type === 'pointerover' }))
const inWindow = (has: boolean) => vi.spyOn(document, 'hasFocus').mockReturnValue(has)

beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  fresh = await import('../../web/fresh.ts')
  reload = vi.spyOn(fresh.page, 'reload').mockImplementation(() => {})
  inWindow(true)
  pointer('pointerleave')
})
afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test('it loads anew when the server has another version, and not before', () => {
  for (const version of [null, 'one', 'one', null, 'one']) fresh.heardVersion(version)
  vi.advanceTimersByTime(60_000)
  expect(reload).not.toHaveBeenCalled()
  fresh.heardVersion('two')
  expect(reload).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(60_000)
  expect(reload).toHaveBeenCalledTimes(1)
})

test('it waits for the pointer to go', () => {
  fresh.heardVersion('one')
  pointer('pointerover')
  fresh.heardVersion('two')
  fresh.heardVersion('two')
  vi.advanceTimersByTime(600_000)
  expect(reload).not.toHaveBeenCalled()
  pointer('pointerleave')
  vi.advanceTimersByTime(5000)
  expect(reload).toHaveBeenCalledTimes(1)
})

test('and for the focus, unless the window has none', () => {
  document.body.innerHTML = '<main tabindex="-1"><button>One</button></main>'
  document.querySelector('button')!.focus()
  fresh.heardVersion('one')
  fresh.heardVersion('two')
  vi.advanceTimersByTime(600_000)
  expect(reload).not.toHaveBeenCalled()
  inWindow(false)
  vi.advanceTimersByTime(5000)
  expect(reload).toHaveBeenCalledTimes(1)
})

test.each([
  ['what somebody typed', '<input name="name">', () => { document.querySelector('input')!.value = 'work' }],
  ['what somebody chose', '<input type="radio">', () => { document.querySelector('input')!.checked = true }],
  ['a key that is shown only now', '<div class="once">wbk_</div>', () => {}],
])('it never takes away %s, also where the window has no focus', (_, html, doing) => {
  document.body.innerHTML = html
  doing()
  inWindow(false)
  fresh.heardVersion('one')
  fresh.heardVersion('two')
  vi.advanceTimersByTime(600_000)
  expect(reload).not.toHaveBeenCalled()
  document.body.innerHTML = '<input name="name" value="as it was">'
  vi.advanceTimersByTime(5000)
  expect(reload).toHaveBeenCalledTimes(1)
})

test('where the server is back at the version of the page, it stays', () => {
  pointer('pointerover')
  for (const version of ['one', 'two', 'one']) fresh.heardVersion(version)
  pointer('pointerleave')
  vi.advanceTimersByTime(60_000)
  expect(reload).not.toHaveBeenCalled()
})
