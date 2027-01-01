// What a link opens: an invitation to join, or a reset of one's password.
import { useCallback, useState } from 'react'
import { call, type Start, useAnswer } from '../api.ts'
import { go, Link } from '../router.tsx'
import { Away } from '../views/Away.tsx'
import { Form, Once, type Values, Wrong } from './Form.tsx'
import { ProviderLinks, sentBack } from './ways.tsx'

type Opened = { kind: 'invite' | 'reset'; email: string; name?: string }

const PASSWORD = { name: 'password', label: 'Password', type: 'password', autoComplete: 'new-password', hint: 'At least 12 characters.' }
// Not to be changed. It is there for the browser too, which stores the password under it.
const addressOf = ({ email }: Opened) =>
  ({ name: 'email', label: 'E-mail address', type: 'email', autoComplete: 'username', defaultValue: email, readOnly: true })

// token: as it stands in the address.
export function Invitation({ token, start }: { token: string; start: Start }) {
  const { data: opened, offline, error } = useAnswer(
    useCallback(() => call<Opened>('GET', `/invitations/${token}`), [token]))
  if (offline) return <Away />
  if (error) {
    return (
      <section className="box">
        <Wrong>{error.message}</Wrong>
        <p><Link to="/signin">Sign in</Link></p>
      </section>
    )
  }
  if (!opened) return null
  return opened.kind === 'reset' ? <Reset token={token} opened={opened} />
    : <Join token={token} opened={opened} start={start} />
}

function Join({ token, opened, start }: { token: string; opened: Opened; start: Start }) {
  const why = sentBack()
  const send = async ({ name, password }: Values) => {
    await call('POST', `/invitations/${token}`, { name, password })
    go('/', { replace: true })
  }
  return (
    <section className="box" aria-labelledby="join">
      <h2 id="join">You are invited</h2>
      {why && <Wrong>{why.code === 'email' ? `This invitation is for ${opened.email}` : why.sentence}</Wrong>}
      <p className="note">Watchbill shows who works on what with Claude Code. Choose how you sign in from now on.</p>
      <Form button="Join" send={send} fields={[
        addressOf(opened),
        { name: 'name', label: 'Name', autoComplete: 'name', defaultValue: opened.name ?? '' },
        PASSWORD,
      ]} />
      <ProviderLinks start={start} verb="Join with" query={`?invitation=${token}`} />
      {(start.google || start.microsoft) && (
        <p className="note">Then no password is needed. The account has to have the address of the invitation.</p>
      )}
    </section>
  )
}

function Reset({ token, opened }: { token: string; opened: Opened }) {
  const [done, setDone] = useState<{ revoked: boolean; admin: boolean }>()
  const send = async ({ password, revokeKeys }: Values) => {
    const revoked = revokeKeys !== undefined
    const { admin } = await call<{ admin: boolean }>('POST', `/invitations/${token}`,
      { password, ...(revoked && { revokeKeys: true }) })
    setDone({ revoked, admin })
  }
  if (done) return <Done {...done} />
  return (
    <section className="box" aria-labelledby="reset">
      <h2 id="reset">Set a new password</h2>
      <p className="note">
        This signs you out everywhere else, and removes the accounts of Google and Microsoft that you added.
      </p>
      <Form button="Set the password" send={send} fields={[addressOf(opened), PASSWORD]}>
        <label className="choice">
          <input type="checkbox" name="revokeKeys" aria-labelledby="revoke" aria-describedby="revoke-more" />
          <span>
            <span id="revoke">Also revoke my API keys</span>
            <small id="revoke-more">Your machines stop reporting until you connect them again.</small>
          </span>
        </label>
      </Form>
    </section>
  )
}

const Done = ({ revoked, admin }: { revoked: boolean; admin: boolean }) => (
  <Once name="Your password is set">
    <h2>Your password is set</h2>
    <p>You are signed in here, and signed out everywhere else.</p>
    <p>If you had added Google or Microsoft, add them again in your <Link to="/profile">profile</Link>.</p>
    {admin && <p>Links that you made stopped working.</p>}
    {revoked
      ? <p>Your API keys are revoked. Make a new one for each machine under <Link to="/keys">Keys</Link>.</p>
      : <p>Your API keys still work. You can revoke them under <Link to="/keys">Keys</Link>.</p>}
    <p><Link to="/">Go to the wall</Link></p>
  </Once>
)
