// @vitest-environment jsdom
// The pages for setup, signing in, people, keys, projects and the profile, against the real routes.
import { act, cleanup, configure, render, screen, waitFor, within } from '@testing-library/react'
import { type UserEvent, userEvent } from '@testing-library/user-event'
import type { FastifyInstance } from 'fastify'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Db } from '../../server/db.ts'
import { createKey, listKeys } from '../../server/keys.ts'
import { OIDC_ERRORS } from '../../server/oidc-errors.ts'
import {
  createInvitation, createReset, greyDays, insertPerson, listPeople, openInvitations, personById, setAdmin, setTeam,
  teamOn, updatePerson,
} from '../../server/people.ts'
import { changeProject, listProjects, resolveProject, setStatus } from '../../server/projects.ts'
import { hashPassword } from '../../server/secrets.ts'
import { createSignIn } from '../../server/signin.ts'
import { App } from '../../web/App.tsx'
import { signedIn, startApp } from '../helpers.ts'
import { Stream, textOf } from './helpers.ts'

const GOOGLE = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' }
const MICROSOFT = { MICROSOFT_CLIENT_ID: 'id', MICROSOFT_CLIENT_SECRET: 'secret', MICROSOFT_TENANT: 'consumers' }
const PASSWORD = 'correct horse battery'
const EVIL = '<img src=x onerror=alert(1)>'

// Each wait ends as soon as it has what it waits for, so a slow machine makes a test slow, and not red: making
// the admin alone takes a second where much else runs.
configure({ asyncUtilTimeout: 30_000 })
vi.setConfig({ testTimeout: 60_000 })

let app: FastifyInstance
let db: Db
let lines: string[]
let user: UserEvent
let jar: string | undefined // the browser's cookie
let asked: string[] // what the page asked the server for
let held: Promise<void> | undefined // answers wait for this
let down: boolean

// The fetch of a browser that talks to the app.
async function browse(url: string, { method = 'GET', body, headers }: RequestInit = {}): Promise<Response> {
  asked.push(`${method} ${url.replace('/api/v1', '')}${body ? ` ${body}` : ''}`)
  if (down) throw new TypeError('Failed to fetch')
  await held
  const res = await app.inject({
    method: method as 'GET', url, payload: body as string,
    headers: { ...headers as Record<string, string>, ...(jar && { cookie: jar }) },
  })
  const set = res.cookies.find(c => c.name === 'watchbill')
  if (set) jar = set.value ? `watchbill=${set.value}` : undefined
  return new Response(res.body, { status: res.statusCode })
}

async function serve(env: Record<string, string> = {}) {
  await app?.close() // closing one twice does nothing
  ;({ app, db, lines } = await startApp({ env }))
}

beforeEach(async () => {
  user = userEvent.setup({ delay: null })
  jar = held = undefined
  asked = []
  down = false
  Stream.all = []
  vi.stubGlobal('EventSource', Stream)
  vi.stubGlobal('fetch', browse)
  await serve()
})
afterEach(async () => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await app.close()
})

function open(address: string) {
  history.replaceState(null, '', address)
  render(<App />)
}

// Signs the browser in as Marko, on a server for a team.
function asMarko({ admin = false, team = true } = {}): string {
  setTeam(db, team)
  const { id, cookie } = signedIn(app, { name: 'Marko', admin })
  jar = cookie
  return id
}
// Another person, with nothing to sign in with unless told.
const person = (name: string, more: { admin?: boolean; password?: string } = {}) =>
  insertPerson(db, { email: `${name.toLowerCase()}@example.com`, name, admin: false, password: null, ...more }, app.now())
const addAccount = (id: string, issuer: string) =>
  db.prepare('INSERT INTO identity (issuer, subject, person) VALUES (?, ?, ?)').run(issuer, `${issuer} ${id}`, id)
const asksFor = (start: string) => asked.filter(line => line.startsWith(start))

const page = () => textOf(document.body)
const says = (text: string) => waitFor(() => expect(page()).toContain(text))
const region = (name: string) => screen.findByRole('region', { name })
const dialog = () => screen.findByRole('dialog')
const field = (label: string | RegExp) => screen.findByLabelText<HTMLInputElement>(label)
const button = (name: string, where: HTMLElement = document.body) => within(where).findByRole('button', { name })
const press = async (name: string, where?: HTMLElement) => user.click(await button(name, where))
const row = async (text: string, where: HTMLElement = document.body) =>
  (await within(where).findByText(text)).closest('li')!
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
const change = () => Stream.last.tell('change')
// What a screen reader says of a field beside its label.
const described = (input: HTMLElement) => (input.getAttribute('aria-describedby') ?? '').split(' ')
  .map(id => document.getElementById(id)?.textContent ?? '').join(' ')

// Every action that takes something away asks first, with the harmless button in focus.
async function asks(name: string, where?: HTMLElement): Promise<HTMLElement> {
  await press(name, where)
  const box = await dialog()
  await waitFor(() => expect(document.activeElement).toBe(within(box).getByRole('button', { name: 'Cancel' })))
  return box
}

describe('setup', () => {
  const CODE = 'Setup code'
  const setupCode = () => /Setup code: (\S+)/.exec(lines.join('\n'))![1]!
  async function fill(code: string) {
    await user.type(await field(CODE), code)
    await user.type(await field('Name'), 'Ana')
    await user.type(await field('E-mail address'), 'ana@example.com')
    await user.type(await field('Password'), PASSWORD)
  }

  test.each(['/', '/setup', '/signin', '/people', '/keys', '/invitation/abc', '/nothing'])(
    'an empty server opens it at %s', async (path) => {
      open(path)
      await screen.findByRole('heading', { name: 'Set up this server' })
      expect(location.pathname).toBe('/setup')
      expect(screen.queryByRole('navigation')).toBeNull()
    })

  test('an error stands beside its field, and what was typed stays; then the wall', async () => {
    open('/')
    await fill('WRONG')
    await user.click(await screen.findByRole('radio', { name: /^A team/ }))
    await press('Create the admin')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('This is not the setup code in the log of the server')
    const code = await field(CODE)
    expect(described(code)).toContain(alert.textContent)
    expect(code.getAttribute('aria-invalid')).toBe('true')
    expect(code.closest('.field')!.contains(alert)).toBe(true)
    expect(document.activeElement).toBe(code)
    expect(code.value).toBe('WRONG')
    expect((await field('Name')).value).toBe('Ana')
    expect((await field('Password')).value).toBe(PASSWORD)
    expect((await field('Password')).getAttribute('aria-invalid')).not.toBe('true')

    await user.clear(code)
    await user.type(code, `${setupCode()}{Enter}`)
    await says('Connect your first machine')
    expect(location.pathname).toBe('/')
    expect(listPeople(db)).toMatchObject([{ name: 'Ana', email: 'ana@example.com', admin: true }])
    expect(teamOn(db)).toBe(true)
  })

  test('it is for one person unless told', async () => {
    open('/')
    await fill(setupCode())
    expect((await screen.findByRole<HTMLInputElement>('radio', { name: /^Just me/ })).checked).toBe(true)
    await press('Create the admin')
    await says('Connect your first machine')
    expect(teamOn(db)).toBe(false)
  })

  test('the browser knows what each field is', async () => {
    open('/')
    const kinds: string[] = []
    for (const label of [CODE, 'Name', 'E-mail address', 'Password']) kinds.push((await field(label)).autocomplete)
    expect(kinds).toEqual(['one-time-code', 'name', 'username', 'new-password'])
  })

  test('a server that is set up never shows it', async () => {
    person('Ana', { admin: true })
    open('/setup')
    await screen.findByRole('heading', { name: 'Sign in' })
    cleanup()
    asMarko()
    open('/setup')
    await says('Connect your first machine')
  })
})

describe('signing in', () => {
  beforeEach(async () => { person('Ana', { admin: true, password: await hashPassword(PASSWORD) }) })

  test('a wrong password is told, what was typed stays, and Enter sends', async () => {
    open('/')
    const [email, password] = [await field('E-mail address'), await field('Password')]
    expect([email.autocomplete, password.autocomplete]).toEqual(['username', 'current-password'])
    await user.type(email, 'ana@example.com')
    await user.type(password, 'wrong{Enter}')
    expect((await screen.findByRole('alert')).textContent).toBe('The e-mail address or the password is wrong')
    expect([email.value, password.value]).toEqual(['ana@example.com', 'wrong'])
    await user.clear(password)
    await user.type(password, `${PASSWORD}{Enter}`)
    await says('Connect your first machine')
    expect(location.pathname).toBe('/')
  })

  test('it is not sent twice', async () => {
    open('/signin')
    await user.type(await field('E-mail address'), 'ana@example.com')
    await user.type(await field('Password'), PASSWORD)
    let release = () => {}
    held = new Promise((ok) => { release = ok })
    const send = await button('Sign in')
    await user.dblClick(send)
    await user.keyboard('{Enter}')
    expect(send.getAttribute('aria-disabled')).toBe('true')
    expect(send.hasAttribute('data-sending')).toBe(true) // which the pointer shows
    release()
    await says('Connect your first machine')
    expect(asksFor('POST /signin')).toHaveLength(1)
  })

  test('Google and Microsoft are offered only where they are set up', async () => {
    open('/signin')
    await screen.findByRole('heading', { name: 'Sign in' })
    expect(screen.queryByRole('link')).toBeNull()
    cleanup()
    await serve(GOOGLE)
    person('Ana', { admin: true })
    open('/signin')
    const google = await screen.findByRole('link', { name: 'Sign in with Google' })
    expect(google.getAttribute('href')).toBe('/api/v1/oidc/google/start')
    expect(screen.queryByRole('link', { name: /Microsoft/ })).toBeNull()
  })

  test.each([['unknown', OIDC_ERRORS.unknown], ['constructor', OIDC_ERRORS.failed], [EVIL, OIDC_ERRORS.failed]])(
    'why Google or Microsoft sent the browser back: %s', async (code, sentence) => {
      open(`/signin?error=${encodeURIComponent(code)}`)
      expect((await screen.findByRole('alert')).textContent).toBe(sentence)
    })

  test('it says how to get a new password', async () => {
    open('/signin')
    await says('An admin can make you a link that sets a new one')
  })

  test('a server that is away is asked again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    down = true
    open('/signin')
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(page()).toContain('The server does not answer')
    down = false
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    vi.useRealTimers()
    await field('Password')
    expect(page()).not.toContain('The server does not answer')
  })
})

describe('a link', () => {
  let admin: string
  beforeEach(() => { admin = person('Owner', { admin: true }); setTeam(db, true) })
  const invite = (name: string | null = 'Ana') =>
    `/invitation/${createInvitation(db, { email: 'ana@example.com', name }, admin, app.now())}`

  test('an invitation is accepted with a name and a password', async () => {
    open(invite())
    const [name, email] = [await field('Name'), await field('E-mail address')]
    expect([name.value, email.value, email.readOnly]).toEqual(['Ana', 'ana@example.com', true])
    expect((await field('Password')).autocomplete).toBe('new-password')
    await user.clear(name)
    await user.type(await field('Password'), 'short{Enter}')
    expect((await screen.findByRole('alert')).textContent).toBe('The password has to have at least 12 characters')
    expect(document.activeElement).toBe(await field('Password'))
    await user.type(name, 'Ana Example')
    await user.clear(await field('Password'))
    await user.type(await field('Password'), `${PASSWORD}{Enter}`)
    await says('Connect your first machine')
    expect(listPeople(db)[1]).toMatchObject({ name: 'Ana Example', email: 'ana@example.com', ways: ['password'] })
  })

  test('or with Google, which a server without it does not offer', async () => {
    open(invite())
    await field('Password')
    expect(screen.queryByRole('link')).toBeNull()
    cleanup()
    await serve({ ...GOOGLE, ...MICROSOFT })
    admin = person('Owner', { admin: true })
    setTeam(db, true)
    const path = invite()
    open(path)
    for (const [name, provider] of [['Google', 'google'], ['Microsoft', 'microsoft']])
      expect((await screen.findByRole('link', { name: `Join with ${name}` })).getAttribute('href'))
        .toBe(`/api/v1/oidc/${provider}/start?invitation=${path.split('/')[2]}`)
  })

  test.each([
    ['email', 'This invitation is for ana@example.com'], ['cancelled', OIDC_ERRORS.cancelled],
  ])('why Google or Microsoft sent the browser back: %s', async (code, sentence) => {
    open(`${invite()}?error=${code}`)
    expect((await screen.findByRole('alert')).textContent).toBe(sentence)
    await field('Password')
  })

  test('one that does not work says so, and is not asked for again', async () => {
    open('/invitation/abc')
    expect((await screen.findByRole('alert')).textContent).toBe('This link does not work any more. Ask for a new one')
    expect(page()).not.toContain('does not answer')
    expect(screen.queryByLabelText('Password')).toBeNull()
    screen.getByRole('link', { name: 'Sign in' })
  })

  describe('that resets a password', () => {
    let ana: string
    beforeEach(() => {
      ana = person('Ana')
      createKey(db, ana, 'workstation', app.now())
      addAccount(ana, 'https://accounts.google.com')
    })
    const reset = async (keys: boolean) => {
      open(`/invitation/${createReset(db, ana, admin, app.now())}`)
      await screen.findByRole('heading', { name: 'Set a new password' })
      expect(screen.queryByLabelText('Name')).toBeNull()
      const box = await field('Also revoke my API keys')
      expect(box.checked).toBe(false)
      expect(described(box)).toBe('Your machines stop reporting until you connect them again.')
      if (keys) await user.click(box)
      await user.type(await field('Password'), PASSWORD)
      await press('Set the password')
      await screen.findByRole('heading', { name: 'Your password is set' })
      return listKeys(db, ana)[0]!.revoked !== null
    }

    test('says what went and what stays, before the wall', async () => {
      expect(await reset(false)).toBe(false)
      expect(asksFor('POST /invitations')[0]).not.toContain('revokeKeys')
      const main = screen.getByRole('main')
      expect(main.textContent)
        .toContain('If you had added Google or Microsoft, add them again in your profile.')
      expect(page()).not.toContain('were removed')
      expect(page()).toContain('Your API keys still work')
      expect(page()).not.toContain('Links that you made')
      expect(within(main).getByRole('link', { name: 'profile' }).getAttribute('href')).toBe('/profile')
      expect(within(main).getByRole('link', { name: 'Keys' }).getAttribute('href')).toBe('/keys')
      await user.click(within(main).getByRole('link', { name: 'Go to the wall' }))
      await says('Connect your first machine')
    })

    test('says to an admin that the links they made are gone', async () => {
      db.prepare('UPDATE person SET admin = 1 WHERE id = ?').run(ana)
      await reset(false)
      expect(page()).toContain('Links that you made stopped working.')
    })

    test('revokes the keys where it is ticked, and does not say that they work', async () => {
      expect(await reset(true)).toBe(true)
      expect(asksFor('POST /invitations')[0]).toContain('"revokeKeys":true')
      expect(page()).not.toContain('still work')
      expect(page()).toContain('Your API keys are revoked')
    })
  })
})

describe('people', () => {
  test('who is no admin has no such page', async () => {
    asMarko()
    open('/people')
    await says('There is no such page.')
    expect(asksFor('GET /people')).toEqual([])
    expect(screen.queryByRole('link', { name: 'People' })).toBeNull()
  })

  test('who stops being an admin while it is open sees nobody any more, and who becomes one sees it at once', async () => {
    const me = asMarko({ admin: true })
    person('Ana', { admin: true })
    open('/people')
    await says('ana@example.com')
    setAdmin(db, me, false)
    await change()
    await says('There is no such page.')
    expect(page()).not.toContain('ana@example.com')
    expect(screen.queryByRole('link', { name: 'People' })).toBeNull()
    setAdmin(db, me, true)
    await change()
    await says('ana@example.com')
    screen.getByRole('link', { name: 'People' })
  })

  test('it shows nobody where the frame does not know yet that they are no admin', async () => {
    const me = asMarko({ admin: true })
    person('Ana', { admin: true })
    open('/people')
    await says('ana@example.com')
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      url.endsWith('/me') ? new Promise(() => {}) : browse(url, init))
    setAdmin(db, me, false)
    await change()
    await says('Only an admin may do this')
    expect(page()).not.toContain('ana@example.com')
    expect(page()).not.toContain('does not answer')
  })

  test('the list says name, address, role and ways to sign in', async () => {
    asMarko({ admin: true })
    const ana = person('Ana', { password: 'x' })
    addAccount(ana, 'https://accounts.google.com')
    addAccount(ana, 'https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0')
    updatePerson(db, ana, { picture: 'https://pictures.example.com/ana.png' })
    open('/people')
    const line = await row('Ana')
    expect(textOf(line)).toContain('ana@example.com')
    expect(textOf(line)).toContain('signs in with password, Google and Microsoft')
    expect(within(line).queryByText('admin')).toBeNull()
    within(await row('Marko')).getByText('admin')
    within(await row('Marko')).getByText('you')
    const picture = line.querySelector('img')!
    expect(picture.alt).toBe('')
    expect(picture.getAttribute('referrerpolicy')).toBe('no-referrer')
    act(() => { picture.dispatchEvent(new Event('error')) })
    expect(line.querySelector('img')).toBeNull()
    expect(textOf(line)).toMatch(/^A Ana/)
  })

  describe('invitations', () => {
    test('a link is shown once, with a copy button, and the server sends no mail', async () => {
      asMarko({ admin: true })
      open('/people')
      const box = await region('Invite somebody')
      await user.type(await field('E-mail address'), 'ana@example.com')
      await user.type(await field(/^Name/), 'Ana{Enter}')
      const link = await within(box).findByText(/^http:\/\/watchbill\.example\.com\/invitation\/[\w-]+$/)
      for (const text of ['ana@example.com', 'The server sends no mail', '7 days', 'shown only now'])
        expect(textOf(box)).toContain(text)
      await press('Copy the link', box)
      expect(await navigator.clipboard.readText()).toBe(link.textContent)
      expect((await field('E-mail address')).value).toBe('')
      const open_ = await row('ana@example.com', await region('Open invitations'))
      expect(textOf(open_)).toContain('works until')
      expect(openInvitations(db, app.now())).toMatchObject([{ email: 'ana@example.com', name: 'Ana' }])

      await user.click(screen.getByRole('link', { name: 'Keys' }))
      await user.click(screen.getByRole('link', { name: 'People' }))
      await region('Open invitations')
      expect(page()).not.toContain('/invitation/')
    })

    test('a second one to the same address says that the first stops working', async () => {
      asMarko({ admin: true })
      open('/people')
      const box = await region('Invite somebody')
      const invite = async (email: string) => {
        const before = box.querySelector('code')?.textContent
        await user.clear(await field('E-mail address')) // user-event does not notice when a form is reset
        await user.type(await field('E-mail address'), `${email}{Enter}`)
        await waitFor(() => expect(box.querySelector('code')?.textContent).not.toBe(before))
      }
      await invite('ana@example.com')
      expect(textOf(box)).not.toContain('earlier link')
      await invite('zoe@example.com')
      expect(textOf(box)).not.toContain('earlier link')
      await invite('Ana@example.com')
      expect(textOf(box)).toContain('An earlier link stops working.')
    })

    test('an error stands beside its field, and a change elsewhere leaves what is typed', async () => {
      asMarko({ admin: true })
      open('/people')
      const email = await field('E-mail address')
      await user.type(email, 'marko@example.com{Enter}')
      const alert = await screen.findByRole('alert')
      expect(described(email)).toContain('There is a person with this address already')
      expect(email.closest('.field')!.contains(alert)).toBe(true)
      person('Zoe')
      await change()
      await says('zoe@example.com')
      expect(email.isConnected).toBe(true)
      expect(email.value).toBe('marko@example.com')
    })

    test('cancelling one asks first, and its link goes too', async () => {
      asMarko({ admin: true })
      open('/people')
      await user.type(await field('E-mail address'), 'Ana@Example.com{Enter}')
      await says('/invitation/')
      const box = await asks('Cancel the invitation of ana@example.com')
      expect(textOf(box)).toContain('ana@example.com')
      expect(textOf(box)).toContain('stops working')
      await press('Cancel the invitation', box)
      await waitFor(() => expect(openInvitations(db, app.now())).toEqual([]))
      await closed()
      expect(page()).not.toContain('/invitation/')
      expect(screen.queryByRole('region', { name: 'Open invitations' })).toBeNull()
    })
  })

  test('a reset link is shown once, says how long it works, and is of the person', async () => {
    asMarko({ admin: true })
    person('Ana')
    open('/people')
    const line = await row('Ana')
    await press('Reset link for Ana', line)
    await within(line).findByText(/\/invitation\/[\w-]+$/)
    for (const text of ['The server sends no mail', 'one day', 'shown only now']) expect(textOf(line)).toContain(text)
    await button('Copy the link', line)
    expect(textOf(line)).not.toContain('earlier link')
    const first = line.querySelector('code')!.textContent
    await press('Reset link for Ana', line)
    await waitFor(() => expect(line.querySelector('code')!.textContent).not.toBe(first))
    expect(textOf(line)).toContain('An earlier link stops working.')
  })

  test('giving the role asks first, and so does taking it', async () => {
    asMarko({ admin: true })
    const ana = person('Ana')
    open('/people')
    const giving = await asks('Make Ana an admin')
    screen.getByRole('dialog', { name: 'Make Ana an admin?' })
    expect(textOf(giving)).toContain(
      'Ana can then do everything you can: see every project, invite and remove people, and take the role from you.')
    expect(personById(db, ana)!.admin).toBe(false)
    await press('Make admin', giving)
    await waitFor(() => expect(personById(db, ana)!.admin).toBe(true))
    await closed()
    const box = await asks('Take admin role from Ana')
    expect(textOf(box)).toContain('Ana')
    expect(textOf(box)).toContain('links')
    await press('Cancel', box)
    await closed()
    expect(personById(db, ana)!.admin).toBe(true)
    expect(document.activeElement).toBe(await button('Take admin role from Ana'))
    await press('Take the role', await asks('Take admin role from Ana'))
    await waitFor(() => expect(personById(db, ana)!.admin).toBe(false))
    await closed()
  })

  test('the last admin stays one: the dialog says why', async () => {
    const me = asMarko({ admin: true })
    open('/people')
    const box = await asks('Take admin role from Marko')
    expect(textOf(box)).toContain('This is you')
    await press('Take the role', box)
    expect((await within(box).findByRole('alert')).textContent)
      .toBe('This is the last admin. Make somebody else an admin first')
    expect(personById(db, me)!.admin).toBe(true)
  })

  test("who takes the role from themselves leaves the page, and sees no link to it", async () => {
    asMarko({ admin: true })
    person('Ana', { admin: true })
    open('/people')
    await press('Take the role', await asks('Take admin role from Marko'))
    await says('Connect your first machine')
    expect(screen.queryByRole('link', { name: 'People' })).toBeNull()
  })

  test('who removes themselves is led to sign in', async () => {
    asMarko({ admin: true })
    person('Ana', { admin: true })
    open('/people')
    const box = await asks('Remove Marko')
    expect(textOf(box)).toContain('This is you')
    await press('Remove', box)
    await screen.findByRole('heading', { name: 'Sign in' })
    expect(listPeople(db).map(p => p.name)).toEqual(['Ana'])
  })

  test('removing asks first, names who and what goes, and the harmless button has the focus', async () => {
    asMarko({ admin: true })
    person('Ana')
    open('/people')
    const box = await asks('Remove Ana')
    screen.getByRole('dialog', { name: 'Remove Ana?' })
    for (const text of ['sign in', 'API keys', 'sessions']) expect(textOf(box)).toContain(text)
    await user.keyboard('{Escape}')
    await closed()
    await user.keyboard('{Enter}') // the focus is back on the button
    await user.keyboard('{Enter}') // Cancel
    await closed()
    expect(asksFor('DELETE')).toEqual([])
    expect(listPeople(db)).toHaveLength(2)
    await press('Remove', await asks('Remove Ana'))
    await waitFor(() => expect(listPeople(db).map(p => p.name)).toEqual(['Marko']))
    await waitFor(() => expect(page()).not.toContain('ana@example.com'))
    expect(document.activeElement).toBe(screen.getByRole('main')) // its button is gone
  })

  describe('the server', () => {
    test('ways to sign in are on, or not set up with a link to the documentation', async () => {
      await serve(GOOGLE)
      asMarko({ admin: true })
      open('/people')
      const box = await region('Server')
      await waitFor(() => expect(textOf(box)).toContain('Google on'))
      expect(textOf(box)).toContain('Microsoft not set up')
      expect(within(box).getByRole('link', { name: /Microsoft/ }).getAttribute('href'))
        .toMatch(/^https:.*\/docs\/sign-in-microsoft\.md$/)
      expect(within(box).queryByRole('link', { name: /Google/ })).toBeNull()
    })

    test('with Just me nobody is invited, and switching to it asks first', async () => {
      const me = asMarko({ admin: true })
      createInvitation(db, { email: 'ana@example.com', name: null }, me, app.now())
      open('/people')
      const box = await region('Server')
      expect((await button('A team', box)).getAttribute('aria-pressed')).toBe('true')
      const asking = await asks('Just me', box)
      expect(textOf(asking)).toContain('do not work until')
      expect(teamOn(db)).toBe(true)
      await press('Switch to Just me', asking)
      await waitFor(() => expect(teamOn(db)).toBe(false))
      await waitFor(() => expect(screen.queryByRole('region', { name: 'Invite somebody' })).toBeNull())
      const open_ = await region('Open invitations')
      expect(textOf(open_)).toContain('They work again if you switch back to a team.')
      const line = await row('ana@example.com', open_)
      expect(line.querySelector('.past')!.textContent).toContain('ana@example.com')
      expect(textOf(line)).not.toContain('works until')
      await press('A team', box)
      await region('Invite somebody')
      expect(teamOn(db)).toBe(true)
      expect(textOf(open_)).not.toContain('They work again')
      expect(textOf(await row('ana@example.com', open_))).toContain('works until')
      expect(open_.querySelector('.past')).toBeNull()
    })

    test('with Just me an open invitation can still be cancelled', async () => {
      const me = asMarko({ admin: true })
      createInvitation(db, { email: 'ana@example.com', name: null }, me, app.now())
      setTeam(db, false)
      open('/people')
      const cancel = await button('Cancel the invitation of ana@example.com')
      expect(cancel.closest('.past')).toBeNull() // it works, and looks like it
      await press('Cancel the invitation', await asks('Cancel the invitation of ana@example.com'))
      await waitFor(() => expect(openInvitations(db, app.now())).toEqual([]))
      await waitFor(() => expect(screen.queryByRole('region', { name: 'Open invitations' })).toBeNull())
    })

    test('the days that silent sessions are kept: fewer ask first', async () => {
      asMarko({ admin: true })
      open('/people')
      const days = await field(/^Days/)
      const set = async (n: string) => { await user.clear(days); await user.type(days, `${n}{Enter}`) }
      expect(days.value).toBe('3')
      await set('31')
      expect((await screen.findByRole('alert')).textContent).toBe('The number of days is not valid')
      expect(described(days)).toContain('The number of days is not valid')
      expect(days.value).toBe('31')
      await set('5')
      await waitFor(() => expect(greyDays(db)).toBe(5))
      await says('Saved')
      await set('2')
      const box = await dialog()
      expect(textOf(box)).toContain('2 days')
      expect(greyDays(db)).toBe(5)
      await press('Cancel', box)
      await closed()
      expect(days.value).toBe('2') // what was typed stays
      await user.type(days, '{Enter}')
      await press('Keep them for 2 days', await dialog())
      await waitFor(() => expect(greyDays(db)).toBe(2))
      await closed()
    })
  })
})

describe('keys', () => {
  test('a new one is shown once, with the command and where to run it', async () => {
    const me = asMarko()
    open('/keys')
    await says('With a key a machine reports to this server and asks who is on an Epic. It can do nothing else here.')
    await user.type(await field('Name'), 'workstation{Enter}')
    const key = (await screen.findByText(/^wbk_[\w-]{43}$/)).textContent
    expect(page()).toContain(`watchbill connect ${location.origin}`)
    const made = screen.getByRole('group', { name: 'The key workstation' })
    expect(within(made).getAllByRole('listitem').map(textOf)).toEqual([
      'In Claude Code, type /workflows-core:watchbill . It sets up the command watchbill .',
      expect.stringMatching(/^In a terminal, not in Claude, run this: watchbill connect .* It asks for the key. This is workstation , and it is shown only now: wbk_/),
    ])
    const guide = within(made).getByRole('link', { name: 'The guide' })
    expect([guide.getAttribute('href'), guide.getAttribute('target')])
      .toEqual(['https://github.com/ihudak/shipwright/blob/main/plugins/workflows-core/docs/commands/watchbill.md', '_blank']) // the key stays
    expect(textOf(made)).toContain('A team sees sessions only on projects that name this server.')
    expect(page()).toContain('shown only now')
    await press('Copy the command')
    expect(await navigator.clipboard.readText()).toBe(`watchbill connect ${location.origin}`)
    await press('Copy the key')
    expect(await navigator.clipboard.readText()).toBe(key)
    expect(listKeys(db, me)).toMatchObject([{ name: 'workstation' }])
    expect((await field('Name')).value).toBe('')

    await user.click(screen.getByRole('link', { name: 'Profile' }))
    await user.click(screen.getByRole('link', { name: 'Keys' }))
    await row('workstation')
    expect(page()).not.toContain('wbk_')
  })

  test('the list says when each was made, last used and revoked, and revoking asks first', async () => {
    const me = asMarko()
    const { id } = createKey(db, me, 'mini', Date.parse('2026-12-01T12:00:00Z'))
    db.prepare('UPDATE api_key SET last_used = ? WHERE id = ?').run(Date.parse('2026-12-15T12:00:00Z'), id)
    createKey(db, me, 'macbook', Date.parse('2026-12-02T12:00:00Z'))
    open('/keys')
    expect(textOf(await row('mini'))).toMatch(/made 1 Dec 2026.*last used 15 Dec 2026/)
    expect(textOf(await row('macbook'))).toContain('never used')
    const box = await asks('Revoke mini')
    expect(textOf(box)).toContain('mini')
    expect(textOf(box)).toContain('stops reporting')
    await press('Revoke', box)
    await waitFor(() => expect(listKeys(db, me)[0]!.revoked).not.toBeNull())
    await closed()
    await waitFor(async () => expect(textOf(await row('mini'))).toMatch(/revoked \d/))
    expect(screen.queryByRole('button', { name: 'Revoke mini' })).toBeNull()
    expect((await row('mini')).previousElementSibling).toBe(await row('macbook')) // what still works stands first
  })

  test('what is typed while the answer is on its way stays', async () => {
    asMarko()
    open('/keys')
    const name = await field('Name')
    await user.type(name, 'one')
    let release = () => {}
    held = new Promise((ok) => { release = ok })
    await user.type(name, '{Enter} and two')
    release()
    await row('one', await region('Your keys'))
    expect(name.value).toBe('one and two')
  })

  test('a key that is revoked is shown no more, also where it was just made', async () => {
    asMarko()
    open('/keys')
    await user.type(await field('Name'), 'mini{Enter}')
    await says('wbk_')
    await press('Revoke', await asks('Revoke mini'))
    await closed()
    expect(page()).not.toContain('wbk_')
  })

  test('the name is missing: beside the field. A change elsewhere leaves what is typed and shown', async () => {
    const me = asMarko()
    open('/keys')
    const name = await field('Name')
    await user.type(name, '{Enter}')
    await screen.findByRole('alert')
    expect(described(name)).toContain('The name is missing')
    await user.type(name, 'one{Enter}')
    await says('wbk_')
    await waitFor(() => expect(name.value).toBe(''))
    await user.clear(name) // user-event does not notice when a form is reset
    await user.type(name, 'half a na')
    createKey(db, me, 'from elsewhere', app.now())
    await change()
    await row('from elsewhere')
    expect(name.value).toBe('half a na')
    expect(page()).toContain('wbk_')
  })
})

describe('copying', () => {
  const show = async () => {
    asMarko()
    open('/keys')
    await user.type(await field('Name'), 'one{Enter}')
    return screen.findByText(/^wbk_/)
  }

  test('says so for two seconds', async () => {
    await show()
    const copy = await button('Copy the key')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    await user.click(copy)
    await waitFor(() => expect(copy.textContent).toBe('Copied'))
    act(() => { vi.advanceTimersByTime(1700) })
    expect(copy.textContent).toBe('Copied')
    act(() => { vi.advanceTimersByTime(400) })
    expect(copy.textContent).toBe('Copy the key')
  })

  test.each([
    ['refuses', () => { vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('no')) }],
    ['has no clipboard, as over plain http', () => { vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue(undefined!) }],
  ])('where the browser %s, the text is selected and a line says to copy it', async (_, refuse) => {
    const key = await show()
    refuse()
    await press('Copy the key')
    await says('The text is selected: copy it by hand')
    expect(getSelection()!.toString()).toBe(key.textContent)
    expect(screen.queryByText('Copied')).toBeNull()
  })
})

describe('projects', () => {
  const AGAIN = 'Reporting this key gets them in again, unless a report says that joining needs an admin.'
  const EACH_AGAIN = 'Each gets in again by reporting this key, unless a report says that joining needs an admin.'
  const ORCHARD = '3f2b8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b10'
  const LANTERN = '7d2f8c1a-6d4e-4f0a-9b7c-2e5a1d8c4b01'
  const report = (who: string, key?: string, more: Partial<Parameters<typeof resolveProject>[2]> = {}) =>
    resolveProject(db, who, { id: ORCHARD, name: 'Orchard', ...(key && { key }), ...more }, app.now())
  const approve = { approval: 'admin' } as const
  // As an admin is told it.
  const orchard = (admin: string) => listProjects(db, admin).find(p => p.id === ORCHARD)!
  const statusOf = (admin: string, who: string) => orchard(admin).people!.find(p => p.id === who)?.status
  // What the page asked the server to try, and what it then had it do.
  const tries = () => asked.filter(line => line.includes('?trial=1'))
  const changes = () => asked.filter(line => /^(PUT|PATCH|DELETE) /.test(line) && !line.includes('?trial=1'))
  const option = async (name: string, where: HTMLElement) =>
    textOf((await button(name, where)).closest<HTMLElement>('.option')!)

  test('who is no admin sees their projects with their state, and nothing of an admin', async () => {
    const me = asMarko()
    const ana = person('Ana')
    report(ana, 'wbp_k')
    report(me, 'wbp_k')
    report(ana, 'wbp_l', { id: LANTERN, name: 'Lantern', ...approve })
    report(me, 'wbp_l', { id: LANTERN, name: 'My lantern', ...approve })
    report(me, undefined, { id: 'addr:1', name: 'example.com/notes' })
    report(me, 'wbp_b', { id: 'B', name: 'Bookstore' })
    setStatus(db, 'B', me, 'removed', { by: ana })
    open('/projects')
    expect(textOf(await region('Orchard'))).toContain('You are in it')
    expect(textOf(await region('My lantern'))).toContain('You wait to be let in')
    expect(textOf(await region('Bookstore'))).toContain('An admin removed you')
    expect(textOf(await region('example.com/notes'))).toContain('Shown to you alone')
    expect(within(screen.getByRole('main')).queryByRole('button')).toBeNull()
    expect(page()).not.toMatch(/Ana|pproval|Forget/)
    expect(asksFor('GET /people')).toEqual([])
  })

  test('without a project it says when one appears', async () => {
    asMarko()
    open('/projects')
    await says('No project yet')
  })

  test('an admin sees who waits on top, and whether the key fits, and lets them in', async () => {
    const me = asMarko({ admin: true })
    const [ana, zoe] = [person('Ana'), person('Zoe')]
    report(ana, 'wbp_k', approve)
    report(zoe, 'wbp_other', { ...approve, name: 'Another orchard' })
    open('/projects')
    const box = await region(ORCHARD) // nobody who is in has reported a name
    expect(within(box).getAllByRole('heading').map(h => h.textContent))
      .toEqual([ORCHARD, 'Waiting to be let in', 'Approval', 'People'])
    expect(textOf(await row('Ana', box))).toContain('key fits')
    expect(textOf(await row('Ana', box))).toContain('calls it “Orchard”')
    expect(textOf(await row('Zoe', box))).toContain('key does not fit')
    expect(textOf(await row('Zoe', box))).toContain('calls it “Another orchard”')
    await press('Let in Ana', box)
    const named = await region('Orchard')
    expect(statusOf(me, ana)).toBe('member')
    expect(tries()).toEqual([`PUT /projects/${ORCHARD}/people/${ana}?trial=1 {"status":"member"}`])
    expect(changes()).toEqual([`PUT /projects/${ORCHARD}/people/${ana} {"status":"member"}`])
    expect(textOf(await row('Ana', named))).toContain('let in by an admin')
    expect(document.activeElement).toBe(screen.getByRole('main')) // its button is gone
  })

  test('refusing asks first, and removes', async () => {
    const me = asMarko({ admin: true })
    const ana = person('Ana')
    report(ana, 'wbp_k', approve)
    open('/projects')
    const box = await asks('Refuse Ana')
    screen.getByRole('dialog', { name: 'Refuse Ana?' })
    expect(textOf(box)).toContain('Ana stays out, also when they report it again, until an admin lets them in.')
    await press('Refuse', box)
    await waitFor(() => expect(statusOf(me, ana)).toBe('removed'))
    await closed()
    await press('Let back in Ana')
    await waitFor(() => expect(statusOf(me, ana)).toBe('member'))
  })

  // Asked before it is done, what the page says is what the server then does.
  describe('letting somebody in', () => {
    test('with another key: theirs can become the project\'s, and it says who then waits, and for what', async () => {
      const me = asMarko({ admin: true })
      const [ana, zoe] = [person('Ana'), person('Zoe')]
      report(ana, 'wbp_k')
      report(zoe, 'wbp_other')
      open('/projects')
      const box = await asks('Let in Zoe')
      const accept = await option('Accept their key', box)
      expect(accept).toContain("Zoe's key becomes the project's. Zoe comes in. "
        + `Ana waits from then on. ${AGAIN}`)
      expect(accept).not.toMatch(/From then on|Nobody/)
      expect(await option("Let in, keep the project's key", box))
        .toBe("Let in, keep the project's key Zoe comes in. Nobody else comes in, and nobody else who is in has to wait.")
      expect([changes(), statusOf(me, zoe)]).toEqual([[], 'pending'])
      await press('Accept their key', box)
      await waitFor(() => expect(statusOf(me, zoe)).toBe('member'))
      expect(statusOf(me, ana)).toBe('pending')
      await closed()
    })

    test('with another key, where their report says that joining needs an admin: both ways make others wait', async () => {
      const me = asMarko({ admin: true })
      const [ana, zoe] = [person('Ana'), person('Zoe')]
      report(ana, 'wbp_k')
      report(zoe, 'wbp_other', approve)
      open('/projects')
      const box = await asks('Let in Zoe')
      for (const way of ['Accept their key', "Let in, keep the project's key"]) {
        const text = await option(way, box)
        expect(text).toContain('Ana waits from then on, until an admin lets them in.')
        expect(text).toContain('From then on joining needs an admin.')
        expect(text).not.toContain('Nobody')
      }
      await press("Let in, keep the project's key", box)
      await waitFor(() => expect(statusOf(me, zoe)).toBe('member'))
      expect(statusOf(me, ana)).toBe('pending')
      await closed()
      expect(textOf(await row('Zoe'))).toContain('Has another key')
      expect(textOf(await row('Ana'))).not.toContain('Has another key')
    })

    test('with the right key: it asks first where others have to wait for it', async () => {
      const me = asMarko({ admin: true })
      const [ana, zoe] = [person('Ana'), person('Zoe')]
      for (const who of [ana, zoe]) report(who, 'wbp_k')
      setStatus(db, ORCHARD, zoe, 'removed', { by: me })
      report(zoe, 'wbp_k', approve)
      open('/projects')
      const box = await asks('Let back in Zoe')
      screen.getByRole('dialog', { name: 'Let back in Zoe?' })
      expect(textOf(box)).toContain('Zoe comes in. Ana waits from then on, until an admin lets them in.')
      expect([changes(), statusOf(me, zoe)]).toEqual([[], 'removed'])
      await press('Let back in', box)
      await waitFor(() => expect(statusOf(me, zoe)).toBe('member'))
      expect(statusOf(me, ana)).toBe('pending')
      await closed()
    })

    test('and where nobody waits for it now, but whoever comes later will', async () => {
      const me = asMarko({ admin: true })
      const zoe = person('Zoe')
      report(zoe, 'wbp_k')
      setStatus(db, ORCHARD, zoe, 'removed', { by: me })
      report(zoe, 'wbp_k', approve)
      open('/projects')
      const box = await asks('Let back in Zoe')
      expect(textOf(box)).toContain('From then on joining needs an admin.')
      expect(changes()).toEqual([])
    })

    test('neither way can be taken while it is not known what follows now', async () => {
      asMarko({ admin: true })
      const [ana, zoe, bo] = [person('Ana'), person('Zoe'), person('Bo')]
      report(ana, 'wbp_k')
      report(zoe, 'wbp_other')
      open('/projects')
      const box = await asks('Let in Zoe')
      const ways = [await button('Accept their key', box), await button("Let in, keep the project's key", box)]
      let release = () => {}
      const trial = new Promise<void>((ok) => { release = ok })
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (url.includes('trial')) await trial
        return browse(url, init)
      })
      report(bo, 'wbp_k')
      await change()
      for (const way of ways) {
        await waitFor(() => expect(way.getAttribute('aria-disabled')).toBe('true'))
        await user.click(way)
      }
      release()
      await waitFor(() => expect(textOf(box)).toContain('Ana and Bo wait from then on'))
      for (const way of ways) expect(way.getAttribute('aria-disabled')).toBe('false')
      expect(changes()).toEqual([])
    })

    test('the question goes once their key fits', async () => {
      asMarko({ admin: true })
      const [ana, zoe] = [person('Ana'), person('Zoe')]
      report(ana, 'wbp_k', approve)
      report(zoe, 'wbp_other')
      open('/projects')
      await asks('Let in Zoe')
      report(zoe, 'wbp_k')
      await change()
      await closed()
      report(zoe, 'wbp_other')
      await change()
      await waitFor(async () => expect(textOf(await row('Zoe'))).toContain('key does not fit'))
      expect(screen.queryByRole('dialog')).toBeNull()
    })
  })

  test('who is in and has a new key: an admin can accept it, and is told what follows', async () => {
    const me = asMarko({ admin: true })
    const [ana, zoe] = [person('Ana'), person('Zoe')]
    report(ana, 'wbp_k')
    report(zoe, 'wbp_k')
    report(ana, 'wbp_new')
    open('/projects')
    expect(textOf(await row('Ana'))).toContain('Has another key')
    const box = await asks("Accept Ana's key")
    expect(textOf(box)).toContain(
      `Ana's key becomes the project's. Zoe waits from then on. ${AGAIN}`)
    await press('Accept their key', box)
    await waitFor(() => expect(statusOf(me, zoe)).toBe('pending'))
    expect(orchard(me).people!.find(p => p.id === ana)!.keyMatches).toBe(true)
  })

  test('who waits for a new key is told how to come back, and that is so for each of several', async () => {
    const me = asMarko({ admin: true })
    const [ana, zoe, bo, cy] = [person('Ana'), person('Zoe'), person('Bo'), person('Cy')]
    for (const who of [ana, zoe, bo, cy]) report(who, 'wbp_k')
    report(ana, 'wbp_new')
    open('/projects')
    const box = await asks("Accept Ana's key")
    expect(textOf(box)).toContain(`Bo, Cy and Zoe wait from then on. ${EACH_AGAIN}`)
    await press('Accept their key', box)
    await closed()
    expect([zoe, bo, cy].map(who => statusOf(me, who))).toEqual(['pending', 'pending', 'pending'])
    report(zoe, 'wbp_new')
    expect([zoe, bo].map(who => statusOf(me, who))).toEqual(['member', 'pending'])
  })

  test('letting one in does not say that others no longer wait', async () => {
    const me = asMarko({ admin: true })
    const [ana, zoe] = [person('Ana'), person('Zoe')]
    report(ana, 'wbp_k', approve)
    report(zoe, 'wbp_other')
    open('/projects')
    const box = await asks('Let in Zoe')
    expect(await option("Let in, keep the project's key", box))
      .toBe("Let in, keep the project's key Zoe comes in. Nobody else comes in, and nobody else who is in has to wait.")
    expect(statusOf(me, ana)).toBe('pending')
  })

  test('a new key, after the approval was switched off, brings the question back', async () => {
    const me = asMarko({ admin: true })
    const ana = person('Ana')
    report(ana, 'wbp_k')
    changeProject(db, ORCHARD, { approval: null }, me)
    report(ana, 'wbp_new')
    open('/projects')
    const box = await asks("Accept Ana's key")
    expect(textOf(box)).toContain('The approval is then undecided, and no longer switched off.')
    expect(textOf(box)).toContain('Nobody else comes in, and nobody else who is in has to wait.')
  })

  test('an open question follows what changes elsewhere, and cannot be answered before it does', async () => {
    const me = asMarko({ admin: true })
    const [ana, zoe, bo] = [person('Ana'), person('Zoe'), person('Bo')]
    for (const who of [ana, zoe]) report(who, 'wbp_k')
    setStatus(db, ORCHARD, ana, 'member', { by: me })
    report(ana, 'wbp_new')
    open('/projects')
    const box = await asks("Accept Ana's key")
    const accept = await button('Accept their key', box)
    expect(textOf(box)).toContain(`Zoe waits from then on. ${AGAIN}`)
    expect(accept.getAttribute('aria-disabled')).toBe('false')

    let trial = new Promise<void>(() => {})
    let release = () => {}
    const hold = () => { trial = new Promise((ok) => { release = ok }) }
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.includes('trial')) await trial
      return browse(url, init)
    })
    hold()
    report(bo, 'wbp_k')
    await change()
    await waitFor(() => expect(accept.getAttribute('aria-disabled')).toBe('true'))
    await user.click(accept)
    release()
    await waitFor(() => expect(accept.getAttribute('aria-disabled')).toBe('false'))
    expect(textOf(box)).toContain(`Bo and Zoe wait from then on. ${EACH_AGAIN}`)
    expect(changes()).toEqual([])

    // Without an answer nobody can say what would follow.
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.includes('trial')) throw new TypeError('Failed to fetch')
      return browse(url, init)
    })
    await change()
    expect((await within(box).findByRole('alert')).textContent).toBe('The server does not answer')
    expect(textOf(box)).not.toContain('Bo and Zoe wait')
    expect(accept.getAttribute('aria-disabled')).toBe('true')
    await user.click(accept)
    expect(changes()).toEqual([])
  })

  test('somebody who was removed and has another key can only come in with the project keeping its own', async () => {
    const me = asMarko({ admin: true })
    const [ana, zoe] = [person('Ana'), person('Zoe')]
    report(ana, 'wbp_k')
    report(zoe, 'wbp_other')
    setStatus(db, ORCHARD, zoe, 'removed', { by: me })
    open('/projects')
    const box = await asks('Let back in Zoe')
    await button("Let in, keep the project's key", box)
    expect(within(box).queryByRole('button', { name: 'Accept their key' })).toBeNull()
    expect(within(box).queryByRole('alert')).toBeNull()
    await press("Let in, keep the project's key", box)
    await waitFor(() => expect(statusOf(me, zoe)).toBe('member'))
  })

  test('the approval: undecided, asked for by hand with who stays, and switched off', async () => {
    const me = asMarko({ admin: true })
    const [ana, zoe, bo] = [person('Ana'), person('Zoe'), person('Bo')]
    for (const who of [me, ana, zoe, bo]) report(who, 'wbp_k')
    setStatus(db, ORCHARD, bo, 'member', { by: me })
    open('/projects')
    const box = await region('Orchard')
    expect(textOf(box)).toContain('Not decided')
    const asking = await asks('Ask for approval', box)
    expect(within(asking).getAllByRole('checkbox').map(c => (c as HTMLInputElement).labels![0]!.textContent))
      .toEqual(['Ana', 'Zoe'])
    expect(textOf(asking)).toContain('Bo and Marko stay in any case')
    expect(within(asking).getAllByRole<HTMLInputElement>('checkbox').some(c => c.checked)).toBe(false)
    expect(textOf(asking)).toContain('From then on joining needs an admin.')
    expect(textOf(asking)).toContain('Ana and Zoe wait from then on, until an admin lets them in.')
    await user.click(within(asking).getByRole('checkbox', { name: 'Ana' }))
    await waitFor(() => expect(textOf(asking)).toContain('Zoe waits from then on, until an admin lets them in.'))
    expect(textOf(asking)).not.toContain('Ana and Zoe')
    expect(within(asking).getAllByRole('checkbox')).toHaveLength(2) // so that a tick can be taken back
    await press('Ask for approval', asking)
    await waitFor(() => expect(orchard(me).approval).toBe('admin'))
    expect([statusOf(me, ana), statusOf(me, zoe), statusOf(me, bo)]).toEqual(['member', 'pending', 'member'])
    await closed()
    expect(textOf(box)).toContain('Joining needs an admin')

    const off = await asks('Switch the approval off', box)
    expect(textOf(off)).toContain("Zoe comes in. From then on whoever reports the project's key is in, unless they were removed.")
    await press('Switch the approval off', off)
    await waitFor(() => expect(orchard(me).approval).toBe('off'))
    expect(statusOf(me, zoe)).toBe('member')
    await closed()
    expect(textOf(box)).toContain('An admin switched the approval off')
  })

  test('switching the approval off, and asking for it, where it moves nobody', async () => {
    const me = asMarko({ admin: true })
    const zoe = person('Zoe')
    report(me, 'wbp_k', approve)
    report(zoe, 'wbp_other')
    open('/projects')
    const off = await asks('Switch the approval off')
    expect(textOf(off)).toContain('Nobody who waits comes in by this.')
    await press('Switch the approval off', off)
    await closed()
    const asking = await asks('Ask for approval')
    expect(textOf(asking)).toContain('Nobody who is in has to wait.')
    expect(textOf(asking)).toContain('Marko stays in any case')
    expect(within(asking).queryByRole('checkbox')).toBeNull()
  })

  test('removing and forgetting ask first, with what follows', async () => {
    const me = asMarko({ admin: true })
    const ana = person('Ana')
    report(ana, 'wbp_k')
    open('/projects')
    const box = await asks('Remove Ana')
    screen.getByRole('dialog', { name: 'Remove Ana from Orchard?' })
    expect(textOf(box)).toContain('Ana no longer sees what the others do in it.')
    expect(textOf(box)).toContain('They do not come back by reporting it: an admin has to let them back in.')
    await press('Remove', box)
    await waitFor(() => expect(statusOf(me, ana)).toBe('removed'))
    await closed()
    const forget = await asks('Forget this project')
    screen.getByRole('dialog', { name: `Forget ${ORCHARD}?` })
    expect(textOf(forget)).toContain(
      'Whoever reports it next waits until you let them in, except admins of this server. People you removed stay removed.')
    await press('Forget this project', forget)
    await waitFor(() => expect(orchard(me)).toBeUndefined())
    await says('No project yet')
  })

  test('forgetting says who is in it no longer, beside what is always so', async () => {
    const me = asMarko({ admin: true })
    const [ana, zoe, bo] = [person('Ana'), person('Zoe'), person('Bo', { admin: true })]
    for (const who of [ana, bo]) report(who, 'wbp_k')
    report(zoe, 'wbp_other')
    setStatus(db, ORCHARD, ana, 'member', { by: me })
    open('/projects')
    const box = await asks('Forget this project')
    expect(textOf(box)).toContain('Ana and Bo are no longer in it. Zoe no longer waits, and is not let in.')
    expect(textOf(box)).toContain('Its sessions are then shown to their owners alone.')
    expect(textOf(box)).not.toContain('still sees')
  })

  test('a server admin who is removed still sees it, and the question says so', async () => {
    const me = asMarko({ admin: true })
    const bo = person('Bo', { admin: true })
    report(bo, 'wbp_k')
    open('/projects')
    const box = await asks('Remove Bo')
    expect(textOf(box)).toContain('Bo is an admin of this server and still sees it.')
    expect(textOf(box)).not.toContain('no longer sees')
    await press('Remove', box)
    await waitFor(() => expect(statusOf(me, bo)).toBe('removed'))
  })

  test('who has reported no key did not join with another one, and there is none to accept', async () => {
    const me = asMarko({ admin: true })
    const [ana, zoe] = [person('Ana'), person('Zoe')]
    report(ana, 'wbp_k')
    report(zoe)
    setStatus(db, ORCHARD, zoe, 'member', { by: me })
    open('/projects')
    const line = await row('Zoe')
    expect(textOf(line)).toContain('reported no key')
    expect(textOf(line)).not.toContain('does not fit')
    expect(textOf(line)).not.toContain('Has another key')
    expect(within(line).queryByRole('button', { name: "Accept Zoe's key" })).toBeNull()
  })

  test('somebody who never reported it can be added, once they are chosen', async () => {
    const me = asMarko({ admin: true })
    const [ana, zoe, bo] = [person('Ana'), person('Zoe'), person('Bo')]
    report(ana, 'wbp_k')
    open('/projects')
    const select = await screen.findByLabelText<HTMLSelectElement>('Add a person who does not report it')
    const chosen = () => select.selectedOptions[0]!.textContent
    expect([...select.options].map(o => o.textContent)).toEqual(['Choose a person', 'Zoe', 'Bo'])
    const add = await button('Add')
    const refused = async () => {
      expect(chosen()).toBe('Choose a person')
      expect(add.getAttribute('aria-disabled')).toBe('true')
      expect(add.hasAttribute('data-sending')).toBe(false) // it waits for a choice, not for the server
      await user.click(add)
      expect([...tries(), ...changes()]).toEqual([])
    }
    await refused()
    // Who is chosen and leaves the list is not replaced by the next one.
    await user.selectOptions(select, 'Zoe')
    expect(add.getAttribute('aria-disabled')).toBe('false')
    report(zoe, 'wbp_k')
    await change()
    await row('Zoe')
    await refused()
    await user.selectOptions(select, 'Bo')
    await press('Add')
    await waitFor(() => expect(statusOf(me, bo)).toBe('member'))
    expect(textOf(await row('Bo'))).toContain('has not reported it')
    expect(textOf(await row('Bo'))).not.toContain('Has another key')
  })

  test('whatever else the server finds is asked about, also what the page would not expect', async () => {
    asMarko({ admin: true })
    const [ana, zoe] = [person('Ana'), person('Zoe'), person('Bo')]
    report(ana, 'wbp_k')
    open('/projects')
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const answer = await browse(url, init)
      if (!url.includes('trial')) return answer
      const found = await answer.json()
      found.changes.push({ id: ana, name: 'Ana', before: 'member', after: 'pending', stillSees: false })
      return Response.json(found)
    })
    await user.selectOptions(await screen.findByLabelText('Add a person who does not report it'), 'Zoe')
    const box = await asks('Add')
    screen.getByRole('dialog', { name: 'Add Zoe?' })
    expect(textOf(box)).toContain(`Zoe comes in. Ana waits from then on. ${AGAIN}`)
    expect(changes()).toEqual([])
    report(zoe, 'wbp_k') // who is asked about needs it no more
    await change()
    await closed()
  })

  test('a change elsewhere shows by itself, and leaves the ticks of an open dialog', async () => {
    asMarko({ admin: true })
    const [ana, zoe] = [person('Ana'), person('Zoe')]
    report(ana, 'wbp_k')
    open('/projects')
    const box = await asks('Ask for approval')
    await user.click(within(box).getByRole('checkbox', { name: 'Ana' }))
    report(zoe, 'wbp_k')
    await change()
    await within(box).findByRole('checkbox', { name: 'Zoe' })
    expect(within(box).getByRole<HTMLInputElement>('checkbox', { name: 'Ana' }).checked).toBe(true)
  })

  test('what others wrote is text', async () => {
    asMarko({ admin: true })
    report(person(EVIL), 'wbp_k', { name: EVIL })
    open('/projects')
    await region(EVIL)
    expect(document.querySelector('img')).toBeNull()
  })
})

describe('the profile', () => {
  test('name, picture and name in Git are saved, and an error stands beside its field', async () => {
    const me = asMarko()
    open('/profile')
    const [name, picture, git] = [await field('Name'), await field('Picture address'), await field('Name in Git')]
    expect([name.value, picture.value, git.value]).toEqual(['Marko', '', ''])
    await user.clear(name)
    await user.type(name, '  Marko Example ')
    await user.type(git, 'marko')
    await user.type(picture, 'http://pictures.example.com/me.png')
    await press('Save')
    await screen.findByRole('alert')
    expect(described(picture)).toContain('The picture has to be an https address')
    expect([name.value, git.value]).toEqual(['  Marko Example ', 'marko'])
    await user.clear(picture)
    await user.type(picture, 'https://pictures.example.com/me.png{Enter}')
    await says('Saved')
    expect(personById(db, me)).toMatchObject(
      { name: 'Marko Example', gitName: 'marko', picture: 'https://pictures.example.com/me.png' })
    await waitFor(() => expect(name.value).toBe('Marko Example')) // as the server has it
    await user.clear(picture)
    await user.click(await button('Save'))
    await waitFor(() => expect(personById(db, me)!.picture).toBeNull())
  })

  test('the size below which Claude should not compact is typed in words, and can be taken away', async () => {
    const me = asMarko()
    open('/profile')
    const size = await field('Warn me where Claude compacts below')
    expect(size.value).toBe('')
    await user.type(size, '400{Enter}')
    await screen.findByRole('alert')
    expect(described(size)).toContain('Write a number of tokens from 100k to 100M, such as 1M, 400k or 1000000')
    expect(personById(db, me)!.compactBelow).toBeNull()
    await user.clear(size)
    await user.type(size, '1000000{Enter}')
    await says('Saved')
    expect(personById(db, me)!.compactBelow).toBe(1_000_000)
    await waitFor(() => expect(size.value).toBe('1M'))
    await user.clear(size)
    await press('Save')
    await waitFor(() => expect(personById(db, me)!.compactBelow).toBeNull())
  })

  test('a change elsewhere shows, and leaves what is being typed', async () => {
    const me = asMarko()
    open('/profile')
    const [name, git] = [await field('Name'), await field('Name in Git')]
    await user.type(name, ' half')
    updatePerson(db, me, { name: 'From elsewhere', gitName: 'elsewhere' })
    await change()
    await waitFor(() => expect(git.value).toBe('elsewhere'))
    expect(name.value).toBe('Marko half')
  })

  test('accounts are added where the provider is set up, and removing one asks first', async () => {
    await serve(GOOGLE)
    const me = asMarko()
    db.prepare("UPDATE person SET password = 'x' WHERE id = ?").run(me)
    open('/profile')
    const ways = await region('Ways to sign in')
    expect((await within(ways).findByRole('link', { name: 'Add Google' })).getAttribute('href'))
      .toBe('/api/v1/oidc/google/start?tie=1')
    expect(textOf(ways)).toContain('Microsoft not set up')
    expect(textOf(ways)).toContain('An admin can make you a link that sets a new one')
    addAccount(me, 'https://accounts.google.com')
    await change()
    const box = await asks('Remove Google', ways)
    expect(textOf(box)).toContain('Google')
    await press('Remove', box)
    await within(ways).findByRole('link', { name: 'Add Google' })
    expect(asksFor('DELETE')).toEqual(['DELETE /me/identities/google'])
  })

  test('an account that was added stays in sight where its provider is not set up any more', async () => {
    await serve(MICROSOFT)
    const me = asMarko()
    addAccount(me, 'https://accounts.google.com')
    addAccount(me, 'https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0')
    open('/profile')
    const ways = await region('Ways to sign in')
    await waitFor(() => expect(textOf(ways)).toContain('Google added, not set up'))
    expect(textOf(ways)).toMatch(/Microsoft added(?!,)/)
    await button('Remove Google', ways)
    expect(within(ways).queryByRole('link', { name: 'Add Google' })).toBeNull()
  })

  test('the only way to sign in stays, and the dialog says why', async () => {
    await serve(GOOGLE)
    addAccount(asMarko(), 'https://accounts.google.com')
    open('/profile')
    const box = await asks('Remove Google')
    await press('Remove', box)
    expect((await within(box).findByRole('alert')).textContent).toBe('This is your only way to sign in')
  })

  test('why adding an account did not work', async () => {
    asMarko()
    open('/profile?error=taken')
    expect((await screen.findByRole('alert')).textContent).toBe(OIDC_ERRORS.taken)
  })

  test('signing out ends it, and leads to signing in', async () => {
    asMarko()
    createSignIn(db, person('Ana', { admin: true }), app.now())
    open('/profile')
    await press('Sign out')
    await screen.findByRole('heading', { name: 'Sign in' })
    expect(location.pathname).toBe('/signin')
    expect(db.prepare('SELECT count(*) AS n FROM signin').get()!.n).toBe(1) // Ana's
  })
})

describe('the frame, when something changes', () => {
  const people = () => screen.queryByRole('link', { name: 'People' })

  test('the link People follows the role at once, and what is being typed stays', async () => {
    const me = asMarko()
    person('Ana', { admin: true })
    open('/keys')
    const name = await field('Name')
    await user.type(name, 'half a na')
    expect(people()).toBeNull()
    setAdmin(db, me, true)
    await change()
    await waitFor(() => expect(people()).not.toBeNull())
    setAdmin(db, me, false)
    await change()
    await waitFor(() => expect(people()).toBeNull())
    expect(name.isConnected).toBe(true)
    expect(name.value).toBe('half a na')
    expect(Stream.all).toHaveLength(1) // a browser has few
  })

  test('where the server does not say who it is, what is known stays', async () => {
    asMarko({ admin: true })
    open('/keys')
    const name = await field('Name')
    await user.type(name, 'half a na')
    down = true
    await change()
    await says('The server does not answer')
    expect(name.isConnected).toBe(true)
    expect(name.value).toBe('half a na')
    expect(people()).not.toBeNull()
  })
})

test('while the server is away a page says so, and keeps what it has', async () => {
  const me = asMarko()
  createKey(db, me, 'mini', app.now())
  open('/keys')
  await row('mini')
  down = true
  await change()
  await says('The server does not answer')
  await row('mini')
  down = false
  await Stream.last.open()
  await waitFor(() => expect(page()).not.toContain('The server does not answer'))
})
