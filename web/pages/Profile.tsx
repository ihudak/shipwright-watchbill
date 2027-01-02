// One's own name, picture and ways to sign in.
import { useEffect } from 'react'
import { ApiError, askMe, askStart, call, type Me, useAnswer, useLive } from '../api.ts'
import { SIZE_RULE, sizeFrom, sizeText } from '../model/context.ts'
import { go, Link } from '../router.tsx'
import { Face } from '../views/Person.tsx'
import { Act, Form, Trouble, type Values, Wrong } from './Form.tsx'
import { HowTo, PROVIDERS, providerOf, sentBack } from './ways.tsx'

// set: gives the frame what is new.
export function Profile({ me, set }: { me: Me; set: (me: Me) => void }) {
  const { data, error, reload } = useLive(askMe)
  useEffect(() => { if (data) set(data) }, [data, set])

  const save = async ({ name, picture, gitName, compactBelow }: Values) => {
    const size = sizeFrom(compactBelow!)
    if (size === undefined) throw new ApiError(400, SIZE_RULE, 'compactBelow')
    set(await call<Me>('PUT', '/me', { name, picture: picture!.trim() || null, gitName, compactBelow: size }))
  }
  return (
    <div className="page">
      <section className="box" aria-labelledby="profile">
        <h2 id="profile">Profile</h2>
        <div className="me">
          <Face name={me.name ?? me.email} picture={me.picture}>{me.name ?? me.email}</Face>
          <span className="hint">{me.email}</span>
        </div>
        <Form button="Save" done="Saved" send={save} fields={[
          { name: 'name', label: 'Name', autoComplete: 'name', defaultValue: me.name ?? '' },
          { name: 'picture', label: 'Picture address', type: 'url', autoComplete: 'off', defaultValue: me.picture ?? '',
            hint: 'An address that begins with https. Without one, the first letter of your name is shown.' },
          { name: 'gitName', label: 'Name in Git', autoComplete: 'off', defaultValue: me.gitName ?? '',
            hint: 'As it stands in your commits.' },
          { name: 'compactBelow', label: 'Warn me where Claude compacts below', autoComplete: 'off',
            defaultValue: sizeText(me.compactBelow),
            hint: 'How many tokens a conversation should be able to hold before Claude shortens it by itself: 1M, 400k or '
              + '1000000. If you leave it empty, you are warned where you have set another size for a session, or where '
              + 'others of your sessions have more.' },
        ]} />
      </section>
      <Ways me={me} reload={reload} />
      <section className="box" aria-label="Signing out">
        <Act run={async () => {
          await call('POST', '/signout')
          go('/signin')
        }}>
          Sign out
        </Act>
      </section>
      <Trouble error={error} />
    </div>
  )
}

function Ways({ me, reload }: { me: Me; reload: () => Promise<void> }) {
  const { data: start } = useAnswer(askStart)
  const why = sentBack()
  return (
    <section className="box" aria-labelledby="ways">
      <h2 id="ways">Ways to sign in</h2>
      {why && <Wrong>{why.sentence}</Wrong>}
      <ul className="rows">
        <li>
          <div>
            <b>Password</b> <span className="chip">{me.ways.includes('password') ? 'on' : 'none'}</span>
            <p className="hint">
              It is not changed here. An admin can make you a link that sets a new one
              {me.admin && <>, and so can you, under <Link to="/people">People</Link></>}.
            </p>
          </div>
        </li>
        {PROVIDERS.map(([provider, name]) => {
          const added = me.ways.some(way => providerOf(way) === provider)
          return (
            <li key={provider}>
              <div>
                <b>{name}</b>{' '}
                {(start || added) && (
                  <span className="chip">
                    {start?.[provider] === false ? (added ? 'added, not set up' : 'not set up') : added ? 'added' : 'not added'}
                  </span>
                )}
                {start?.[provider] === false && me.admin && <p className="hint"><HowTo provider={provider} name={name} /></p>}
              </div>
              <div className="acts">
                {added ? (
                  <Act name={`Remove ${name}`} run={() => call('DELETE', `/me/identities/${provider}`).then(reload)} ask={{
                    title: `Remove your account of ${name}?`, action: 'Remove',
                    text: `You can no longer sign in with ${name}, until you add it again. `
                      + 'You are signed out everywhere but here.',
                  }}>
                    Remove
                  </Act>
                ) : start?.[provider] && (
                  <a className="button" href={`/api/v1/oidc/${provider}/start?tie=1`} aria-label={`Add ${name}`}>Add</a>
                )}
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
