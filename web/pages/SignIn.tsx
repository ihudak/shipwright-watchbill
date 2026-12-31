import { call, type Start } from '../api.ts'
import { go } from '../router.tsx'
import { Form, type Values, Wrong } from './Form.tsx'
import { ProviderLinks, sentBack } from './ways.tsx'

const send = async ({ email, password }: Values) => {
  await call('POST', '/signin', { email, password })
  go('/', { replace: true })
}

export function SignIn({ start }: { start: Start }) {
  const why = sentBack()
  return (
    <section className="box" aria-labelledby="signin">
      <h2 id="signin">Sign in</h2>
      {why && <Wrong>{why.sentence}</Wrong>}
      <Form button="Sign in" send={send} fields={[
        { name: 'email', label: 'E-mail address', type: 'email', autoComplete: 'username' },
        { name: 'password', label: 'Password', type: 'password', autoComplete: 'current-password' },
      ]} />
      <ProviderLinks start={start} verb="Sign in with" />
      <p className="note">Forgot your password? An admin can make you a link that sets a new one.</p>
    </section>
  )
}
