// The first visit to an empty server: whoever has the code of its log becomes the admin.
import { call } from '../api.ts'
import { go } from '../router.tsx'
import { Form, type Values } from './Form.tsx'

const send = async ({ code, name, email, password, team }: Values) => {
  await call('POST', '/setup', { code, name, email, password, team: team === 'yes' })
  go('/', { replace: true })
}

export const Setup = () => (
  <section className="box" aria-labelledby="setup">
    <h2 id="setup">Set up this server</h2>
    <p className="note">You become its admin. This page is shown once.</p>
    <Form button="Create the admin" send={send} fields={[
      { name: 'code', label: 'Setup code', autoComplete: 'one-time-code', autoCapitalize: 'characters', spellCheck: false,
        hint: 'The server printed it to its log when it started.' },
      { name: 'name', label: 'Name', autoComplete: 'name' },
      { name: 'email', label: 'E-mail address', type: 'email', autoComplete: 'username' },
      { name: 'password', label: 'Password', type: 'password', autoComplete: 'new-password', hint: 'At least 12 characters.' },
    ]}>
      <fieldset>
        <legend>Who is this server for?</legend>
        <label className="choice">
          <input type="radio" name="team" value="no" defaultChecked />
          <span>Just me<small>One account, nobody to invite.</small></span>
        </label>
        <label className="choice">
          <input type="radio" name="team" value="yes" />
          <span>A team<small>You invite people by their e-mail address.</small></span>
        </label>
        <p className="hint">You can switch at any time, under People.</p>
      </fieldset>
    </Form>
  </section>
)
