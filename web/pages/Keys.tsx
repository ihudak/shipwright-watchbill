// One's own API keys, with which the machines report.
import { useState } from 'react'
import type { listKeys } from '../../server/keys.ts'
import { call, useLive } from '../api.ts'
import { dateAndTime } from '../model/time.ts'
import { Steps } from '../views/Connect.tsx'
import { Act, Copy, Form, Once, Trouble, type Values } from './Form.tsx'

type Key = ReturnType<typeof listKeys>[number]
const ask = () => call<Key[]>('GET', '/keys')

export function Keys({ team }: { team: boolean }) {
  const { data: keys = [], error, reload } = useLive(ask)
  const [made, setMade] = useState<{ id: string; name: string; key: string }>()

  const make = async ({ name }: Values) => {
    setMade({ name: name!, ...await call<{ id: string; key: string }>('POST', '/keys', { name }) })
    void reload() // not waited for, so that the field is free for the next name at once
  }
  const revoke = async (id: string) => {
    await call('DELETE', `/keys/${id}`)
    setMade(last => last?.id === id ? undefined : last)
    await reload()
  }
  return (
    <div className="page">
      <section className="box" aria-labelledby="make">
        <h2 id="make">Make a key</h2>
        <p className="note">
          With a key a machine reports to this server and asks who is on an Epic. It can do nothing else here. Make one
          for each machine, and one for each group of containers.
        </p>
        <Form button="Make a key" send={make}
          fields={[{ name: 'name', label: 'Name', hint: 'Such as the name of the machine.', autoComplete: 'off' }]} />
        {made && (
          <Once key={made.key} name={`The key ${made.name}`}>
            <Steps team={team}>
              In a terminal, not in Claude, run this:
              <Copy text={`watchbill connect ${location.origin}`} what="the command" />
              It asks for the key. This is <b>{made.name}</b>, and it is shown only now:
              <Copy text={made.key} what="the key" />
            </Steps>
          </Once>
        )}
      </section>
      {keys.length > 0 && (
        <section className="box" aria-labelledby="keys">
          <h2 id="keys">Your keys</h2>
          <ul className="rows">
            {/* Those that still work first. */}
            {[...keys.filter(k => !k.revoked), ...keys.filter(k => k.revoked)].map(k => (
              <li key={k.id}>
                <div>
                  <b>{k.name}</b> {k.revoked && <span className="chip">revoked</span>}
                  <p className="hint">
                    made {dateAndTime(k.created!)} · {k.lastUsed ? `last used ${dateAndTime(k.lastUsed)}` : 'never used'}
                    {k.revoked && ` · revoked ${dateAndTime(k.revoked)}`}
                  </p>
                </div>
                {!k.revoked && (
                  <div className="acts">
                    <Act name={`Revoke ${k.name}`} run={() => revoke(k.id)} ask={{
                      title: `Revoke the key ${k.name}?`, action: 'Revoke',
                      text: 'The machine that uses it stops reporting until you connect it with another key. '
                        + 'A revoked key never works again.',
                    }}>
                      Revoke
                    </Act>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <Trouble error={error} />
    </div>
  )
}
