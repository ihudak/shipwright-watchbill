// For admins: who is here, who is invited, and the settings of the server.
import { useState } from 'react'
import type { ListedPerson, OpenInvitation } from '../../server/people.ts'
import { askStart, call, type Me, useAnswer, useLive } from '../api.ts'
import { dateAndTime } from '../model/time.ts'
import { go } from '../router.tsx'
import { Face } from '../views/Person.tsx'
import { listed, many } from '../views/words.ts'
import { Act, Ask, Form, type NewLink, OnceLink, Trouble, useWork, type Values, Wrong } from './Form.tsx'
import { HowTo, PROVIDERS, wayName } from './ways.tsx'

type Settings = { team: boolean; greyDays: number }

async function ask() {
  const [{ people, invitations }, settings] = await Promise.all([
    call<{ people: ListedPerson[]; invitations: OpenInvitation[] }>('GET', '/people'),
    call<Settings>('GET', '/settings'),
  ])
  return { people, invitations, settings }
}

type Reload = { reload: () => Promise<void> }

// set: gives the frame what is new of the person who looks.
export function People({ me, set }: { me: Me; set: (me: Me) => void }) {
  const { data, error, reload } = useLive(ask)
  // Whoever is no admin any more sees nothing of what was there.
  if (!data || error?.status === 403) return <Trouble error={error} />
  const { people, invitations, settings } = data
  return (
    <div className="page">
      <section className="box" aria-labelledby="people">
        <h2 id="people">People</h2>
        <ul className="rows">
          {people.map(p => <PersonRow key={p.id} p={p} me={me} set={set} reload={reload} />)}
        </ul>
      </section>
      <Invite team={settings.team} invitations={invitations} reload={reload} />
      <Server settings={settings} reload={reload} />
      <Trouble error={error} />
    </div>
  )
}

function PersonRow({ p, me, set, reload }: { p: ListedPerson; me: Me; set: (me: Me) => void } & Reload) {
  const [made, setMade] = useState<NewLink>()
  const name = p.name ?? p.email
  const own = p.id === me.id
  const setAdmin = async (admin: boolean) => {
    await call('PATCH', `/people/${p.id}`, { admin })
    if (!own) return reload()
    set({ ...me, admin })
    go('/') // this page is for admins
  }
  return (
    <li>
      <div>
        <Face name={name} picture={p.picture}>
          <b>{name}</b>
          {own && <span className="chip">you</span>}
          {p.admin && <span className="chip strong">admin</span>}
        </Face>
        <p className="hint">
          {p.email} · {p.ways.length ? `signs in with ${listed(p.ways.map(wayName))}` : 'has no way to sign in yet'}
        </p>
      </div>
      <div className="acts">
        <Act name={`Reset link for ${name}`}
          run={async () => setMade(await call<NewLink>('POST', `/people/${p.id}/reset`))}>
          Reset link
        </Act>
        {p.admin ? (
          <Act name={`Take admin role from ${name}`} run={() => setAdmin(false)} ask={{
            title: `Take the admin role from ${name}?`, action: 'Take the role',
            text: <>
              {own && <p>This is you: you cannot give it back to yourself.</p>}
              <p>
                {name} no longer sees this page, and no project that they are in only as an admin. The links that they
                made and that nobody has used stop working.
              </p>
            </>,
          }}>
            Take admin role
          </Act>
        ) : (
          <Act name={`Make ${name} an admin`} run={() => setAdmin(true)} ask={{
            title: `Make ${name} an admin?`, action: 'Make admin',
            text: `${name} can then do everything you can: see every project, invite and remove people, and take the `
              + 'role from you.',
          }}>
            Make admin
          </Act>
        )}
        <Act name={`Remove ${name}`} run={() => call('DELETE', `/people/${p.id}`).then(reload)} ask={{
          title: `Remove ${name}?`, action: 'Remove',
          text: <>
            {own && <p>This is you: you are signed out at once.</p>}
            <p>
              {name} can no longer sign in, and their machines can no longer report. Their API keys, their machines and
              sessions on the wall, their places in projects, and the links that they made go too.
            </p>
            <p>To come back they need a new invitation.</p>
          </>,
        }}>
          Remove
        </Act>
      </div>
      {made && <OnceLink {...made} name={`Link that sets a new password for ${name}`} lasts="one day" />}
    </li>
  )
}

// On a server for one person nobody can be invited. The open invitations stay in sight: they come back
// to life with the team.
function Invite({ team, invitations, reload }: { team: boolean; invitations: OpenInvitation[] } & Reload) {
  const [made, setMade] = useState<NewLink & { email: string }>()
  const send = async ({ email, name }: Values) => {
    const link = await call<NewLink>('POST', '/invitations', { email, name })
    setMade({ email: email!.trim().toLowerCase(), ...link }) // as the server keeps it
    void reload() // not waited for, so that the fields are free for the next one at once
  }
  const cancel = async ({ id, email }: OpenInvitation) => {
    await call('DELETE', `/invitations/${id}`)
    setMade(last => last?.email === email ? undefined : last)
    await reload()
  }
  return (
    <>
      {team && (
        <section className="box" aria-labelledby="invite">
          <h2 id="invite">Invite somebody</h2>
          <Form button="Make a link" send={send} fields={[
            { name: 'email', label: 'E-mail address', type: 'email', autoComplete: 'off' },
            { name: 'name', label: 'Name, if you like', autoComplete: 'off', hint: 'They can change it.' },
          ]} />
          {made && <OnceLink {...made} name={`Invitation of ${made.email}`} lasts="7 days" />}
        </section>
      )}
      {invitations.length > 0 && (
        <section className="box" aria-labelledby="open">
          <h2 id="open">Open invitations</h2>
          {!team && <p className="note">They work again if you switch back to a team.</p>}
          <ul className="rows">
            {invitations.map(i => (
              <li key={i.id}>
                <div>
                  <b className={team ? undefined : 'past'}>{i.email}</b>
                  <p className="hint">
                    {i.name && `${i.name} · `}{team ? 'works until' : 'does not work now · runs out'} {dateAndTime(i.expires)}
                  </p>
                </div>
                <div className="acts">
                  <Act name={`Cancel the invitation of ${i.email}`} run={() => cancel(i)} ask={{
                    title: `Cancel the invitation of ${i.email}?`, action: 'Cancel the invitation',
                    text: 'Its link stops working. You can invite them again with a new one.',
                  }}>
                    Cancel
                  </Act>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

function Server({ settings, reload }: { settings: Settings } & Reload) {
  const { data: start } = useAnswer(askStart)
  const save = (changes: Partial<Settings>) => call('PUT', '/settings', changes).then(reload)
  return (
    <section className="box" aria-labelledby="server">
      <h2 id="server">Server</h2>
      <ForWhom team={settings.team} save={save} />
      <Days days={settings.greyDays} save={save} />
      <h3>Ways to sign in</h3>
      <ul className="rows">
        <li><b>E-mail address and password</b><span className="chip">on</span></li>
        {PROVIDERS.map(([provider, name]) => (
          <li key={provider}>
            <b>{name}</b>
            {start && <span className="chip">{start[provider] ? 'on' : 'not set up'}</span>}
            {start && !start[provider] && <HowTo provider={provider} name={name} />}
          </li>
        ))}
      </ul>
    </section>
  )
}

type Save = { save: (changes: Partial<Settings>) => Promise<unknown> }

function ForWhom({ team, save }: { team: boolean } & Save) {
  const { error, work } = useWork()
  const [asked, setAsked] = useState(false)
  return (
    <>
      <h3 id="for">Who is this server for?</h3>
      <div className="seg" role="group" aria-labelledby="for">
        <button type="button" aria-pressed={!team} onClick={() => setAsked(team)}>Just me</button>
        <button type="button" aria-pressed={team}
          onClick={() => { if (!team) void work(() => save({ team: true })) }}>
          A team
        </button>
      </div>
      <p className="hint">{team ? 'You can invite people.' : 'Nobody can be invited.'}</p>
      {error && <Wrong>{error.message}</Wrong>}
      {asked && (
        <Ask title="Switch to Just me?" action="Switch to Just me" run={() => save({ team: false })}
          close={() => setAsked(false)}
          text="Nobody can be invited, and the open invitations do not work until you switch back. Who is here already stays." />
      )}
    </>
  )
}

const inDays = (n: number) => many(n, 'day')

function Days({ days, save }: { days: number } & Save) {
  const [fewer, setFewer] = useState<number>()
  const send = async (values: Values) => {
    const greyDays = Number(values.greyDays)
    // What the server would refuse is not worth a question.
    if (greyDays < 1 || greyDays >= days || !Number.isInteger(greyDays)) return save({ greyDays })
    setFewer(greyDays)
    return false
  }
  return (
    <>
      <Form button="Save" done="Saved" send={send} fields={[{
        name: 'greyDays', label: 'Days that silent sessions are kept', type: 'number', min: 1, max: 30, defaultValue: days,
        hint: 'A session is silent when its machine no longer reports, such as one that is switched off. From 1 to 30.',
      }]} />
      {fewer !== undefined && (
        <Ask title={`Keep silent sessions for ${inDays(fewer)} only?`} action={`Keep them for ${inDays(fewer)}`}
          run={() => save({ greyDays: fewer })} close={() => setFewer(undefined)}
          text={`Sessions and machines that have been silent for longer than ${inDays(fewer)} leave everybody's wall. `
            + 'They come back when their machine reports them again.'} />
      )}
    </>
  )
}
