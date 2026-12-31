// The projects of the person who looks, and for admins who is in each and who waits.
import { type ReactNode, useId, useState } from 'react'
import type { ListedPerson } from '../../server/people.ts'
import type { ListedProject } from '../../server/projects.ts'
import { ApiError, call, type Me, useLive } from '../api.ts'
import { isPrivate } from '../model/project.ts'
import { Cancel, Question } from '../views/Dialog.tsx'
import { Face } from '../views/Person.tsx'
import { Sign } from '../views/State.tsx'
import { listed } from '../views/words.ts'
import { Act, Trouble, useWork, Wrong } from './Form.tsx'

type InProject = NonNullable<ListedProject['people']>[number]
type Everybody = Pick<ListedPerson, 'id' | 'name' | 'email'>[]

async function ask() {
  const projects = await call<ListedProject[]>('GET', '/projects')
  // The server says who decides about projects: only they are given the people of each.
  const managed = projects.some(p => p.people)
  const everybody: Everybody = managed ? (await call<{ people: ListedPerson[] }>('GET', '/people')).people : []
  return { projects, everybody }
}

export function Projects({ me }: { me: Me }) {
  const { data, error, reload } = useLive(ask)
  if (!data) return <Trouble error={error} />
  const { projects } = data
  const others = data.everybody.filter(e => e.id !== me.id) // an admin who adds themselves gets nothing by it
  const waiting = projects.flatMap(p => (p.people ?? []).filter(one => one.status === 'pending')
    .map(one => `${nameOf(one)} (${titleOf(p)})`))
  return (
    <div className="page">
      {waiting.length > 0 && (
        <p className="clash"><Sign sign="!" color="needs-you"><span>Waiting to be let in: {listed(waiting)}</span></Sign></p>
      )}
      {!projects.length && (
        <p className="note">
          No project yet. One shows up here when a session runs a Shipwright command on it.
        </p>
      )}
      {projects.map(p => (
        <section key={p.id} className="box" aria-label={titleOf(p)}>
          <h2>{titleOf(p)}</h2>
          <p className="note">{ownState(p)}</p>
          {p.people && (
            <Managed project={p} people={p.people} approval={p.approval ?? null} everybody={others} reload={reload} />
          )}
        </section>
      ))}
      <Trouble error={error} />
    </div>
  )
}

const titleOf = (p: ListedProject): string => p.name ?? p.id
const nameOf = (p: { id: string; name: string | null }): string => p.name ?? p.id

function ownState({ id, status }: ListedProject): string {
  if (isPrivate(id)) return 'Shown to you alone: its repository has no project.yml yet.'
  if (status === 'member') return 'You are in it.'
  if (status === 'pending') return 'You wait until an admin lets you in. Until then your sessions of it are shown to you alone.'
  if (status === 'removed') return 'An admin removed you. Your sessions of it are shown to you alone.'
  return 'You are not in it. You see it as an admin.'
}

type Of = { project: ListedProject; reload: () => Promise<void> }
type ManagedProps = Of & { people: InProject[]; approval: 'admin' | 'off' | null; everybody: Everybody }

function Managed({ project, people, approval, everybody, reload }: ManagedProps) {
  const waiting = people.filter(p => p.status === 'pending')
  const others = people.filter(p => p.status !== 'pending')
  const missing = everybody.filter(e => !people.some(p => p.id === e.id))
  const of = { project, reload }
  return (
    <>
      {waiting.length > 0 && (
        <>
          <h3>Waiting to be let in</h3>
          <ul className="rows">
            {waiting.map(p => (
              <Row key={p.id} p={p}>
                <LetIn {...of} p={p}>Let in</LetIn>
                <Act name={`Refuse ${nameOf(p)}`} run={() => remove(of, p)} ask={{
                  title: `Refuse ${nameOf(p)}?`, action: 'Refuse',
                  text: `${nameOf(p)} stays out of ${titleOf(project)}, also when they report it again, until an admin `
                    + 'lets them in.',
                }}>
                  Refuse
                </Act>
              </Row>
            ))}
          </ul>
        </>
      )}
      <h3>Approval</h3>
      <Approval {...of} people={people} approval={approval} />
      <h3>People</h3>
      <ul className="rows">
        {others.map(p => (
          <Row key={p.id} p={p}>
            {hasOtherKey(p) && (
              <Act name={`Accept ${nameOf(p)}'s key`} run={() => acceptKey(of, p)} ask={{
                title: `Accept ${nameOf(p)}'s key?`, action: 'Accept their key', text: whatFollows(p),
              }}>
                Accept their key
              </Act>
            )}
            {p.status === 'removed' ? <LetIn {...of} p={p}>Let back in</LetIn> : (
              <Act name={`Remove ${nameOf(p)}`} run={() => remove(of, p)} ask={{
                title: `Remove ${nameOf(p)} from ${titleOf(project)}?`, action: 'Remove',
                text: `${nameOf(p)} no longer sees it, and nobody else sees their sessions of it. They do not come back `
                  + 'by reporting it: an admin has to let them back in.',
              }}>
                Remove
              </Act>
            )}
          </Row>
        ))}
      </ul>
      {!others.length && <p className="note">Nobody is in it.</p>}
      {missing.length > 0 && <Add {...of} missing={missing} />}
      <div className="last">
        <Act run={() => call('DELETE', `/projects/${idOf(project)}`).then(reload)} ask={{
          title: `Forget ${titleOf(project)}?`, action: 'Forget this project',
          text: <>
            <p>Its name, its key and who is in it go. Its sessions are then shown to their owners alone.</p>
            <p>Whoever reports it next waits until you let them in. People you removed stay removed.</p>
          </>,
        }}>
          Forget this project
        </Act>
      </div>
    </>
  )
}

const idOf = (project: ListedProject) => encodeURIComponent(project.id) // a report can name it anything

const letIn = ({ project, reload }: Of, person: string, more?: { keepKey: true }) =>
  call('PUT', `/projects/${idOf(project)}/people/${person}`, { status: 'member', ...more }).then(reload)
const remove = ({ project, reload }: Of, p: InProject) =>
  call('PUT', `/projects/${idOf(project)}/people/${p.id}`, { status: 'removed' }).then(reload)
const acceptKey = ({ project, reload }: Of, p: InProject) =>
  call('PATCH', `/projects/${idOf(project)}`, { acceptKeyOf: p.id }).then(reload)

const whatFollows = (p: InProject) => (
  <p>
    {nameOf(p)}'s key becomes the project's. Everybody who has not reported this key yet waits until they do, except
    admins and people an admin let in.
  </p>
)

// Who never reported the project has no key to compare.
const hasOtherKey = (p: InProject) => p.status === 'member' && !p.keyMatches && p.reportedName !== null

function Row({ p, children }: { p: InProject; children: ReactNode }) {
  const facts = [
    p.status === 'removed' && 'removed',
    p.letIn && 'let in by an admin',
    p.admin && 'an admin of the server',
    p.status === 'member' && !p.letIn && !p.admin && 'in by the key',
    p.reportedName === null ? 'has not reported it' : p.keyMatches ? 'key fits' : 'key does not fit',
    p.reportedName !== null && `calls it “${p.reportedName}”`,
  ]
  return (
    <li>
      <div>
        <Face name={nameOf(p)}><b>{nameOf(p)}</b></Face>
        <p className="hint">{facts.filter(Boolean).join(' · ')}</p>
        {hasOtherKey(p) && <Sign sign="!" color="needs-you"><span>Joined with another key</span></Sign>}
      </div>
      <div className="acts">{children}</div>
    </li>
  )
}

// Lets in who waits, and back in who was removed. Where their key is another than the project's, the
// server asks what is to become of it, and so does this.
function LetIn({ p, children, ...of }: Of & { p: InProject; children: string }) {
  const [other, setOther] = useState(false)
  const tryIt = async () => {
    try {
      await letIn(of, p.id)
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 409)) throw error
      setOther(true)
    }
  }
  return (
    <>
      <Act name={`${children} ${nameOf(p)}`} run={tryIt}>{children}</Act>
      {other && <OtherKey {...of} p={p} close={() => setOther(false)} />}
    </>
  )
}

function OtherKey({ p, close, ...of }: Of & { p: InProject; close: () => void }) {
  const { busy, error, work } = useWork()
  const choose = (run: () => Promise<unknown>) => () => void work(async () => {
    await run()
    close()
  })
  return (
    <Question title={`Let in ${nameOf(p)} with another key?`} close={close}>
      <p>The key that {nameOf(p)} reported is not the project's.</p>
      {error && <Wrong>{error.message}</Wrong>}
      {/* Only the key of somebody who is in or waits can be accepted. */}
      {p.status !== 'removed' && (
        <div className="option">
          <button type="button" aria-disabled={busy} onClick={choose(() => acceptKey(of, p))}>Accept their key</button>
          {whatFollows(p)}
        </div>
      )}
      <div className="option">
        <button type="button" aria-disabled={busy} onClick={choose(() => letIn(of, p.id, { keepKey: true }))}>
          Let in, keep the project's key
        </button>
        <p>{nameOf(p)} is in, and nothing changes for anybody else.</p>
      </div>
      <div className="answers"><Cancel close={close} /></div>
    </Question>
  )
}

const APPROVAL = {
  admin: 'Joining needs an admin. Whoever no admin let in waits, also with the right key.',
  off: "An admin switched the approval off. Whoever has the project's key is in, until you accept another key.",
  undecided: "Not decided. Whoever has the project's key is in, until somebody's machine reports that joining needs an admin.",
}

function Approval({ people, approval, ...of }: Of & Pick<ManagedProps, 'people' | 'approval'>) {
  const [asking, setAsking] = useState(false)
  const change = (body: object) => call('PATCH', `/projects/${idOf(of.project)}`, body).then(of.reload)
  const enter = people.filter(p => p.status === 'pending' && p.keyMatches).map(nameOf)
  return (
    <>
      <p>{APPROVAL[approval ?? 'undecided']}</p>
      <div className="acts">
        {approval === 'admin' ? (
          <Act run={() => change({ approval: null })} ask={{
            title: `Switch the approval off for ${titleOf(of.project)}?`, action: 'Switch the approval off',
            text: "Nobody who has the project's key is kept waiting any more. "
              + (enter.length ? `At once this lets in ${listed(enter)}.` : 'Nobody waits with the right key now.'),
          }}>
            Switch the approval off
          </Act>
        ) : <button type="button" onClick={() => setAsking(true)}>Ask for approval</button>}
      </div>
      {asking && (
        <AskForApproval title={titleOf(of.project)} people={people.filter(p => p.status === 'member')}
          run={stays => change({ approval: 'admin', letIn: stays })} close={() => setAsking(false)} />
      )}
    </>
  )
}

type AskForApprovalProps = {
  title: string; people: InProject[]; run: (stays: string[]) => Promise<unknown>; close: () => void
}

// people: who is in now. Nobody is ticked, so that nobody stays by oversight.
function AskForApproval({ title, people, run, close }: AskForApprovalProps) {
  const { busy, error, work } = useWork()
  const [ticked, setTicked] = useState<string[]>([])
  const safe = people.filter(p => p.letIn || p.admin)
  const others = people.filter(p => !p.letIn && !p.admin)
  const tick = (id: string) => setTicked(all => all.includes(id) ? all.filter(one => one !== id) : [...all, id])
  return (
    <Question title={`Ask for approval in ${title}?`} close={close}>
      <p>From then on, whoever joins waits until an admin lets them in.</p>
      {others.length > 0 && (
        <fieldset>
          <legend>Tick who stays. Everybody else who is in waits, too:</legend>
          {others.map(p => (
            <label key={p.id} className="choice">
              <input type="checkbox" checked={ticked.includes(p.id)} onChange={() => tick(p.id)} />
              <span>{nameOf(p)}</span>
            </label>
          ))}
        </fieldset>
      )}
      {safe.length > 0 && (
        <p>{listed(safe.map(nameOf))} {safe.length === 1 ? 'stays' : 'stay'} in any case: admins, and people an admin let in.</p>
      )}
      {error && <Wrong>{error.message}</Wrong>}
      <div className="answers">
        <Cancel close={close} />
        <button type="button" className="main" aria-disabled={busy} onClick={() => void work(async () => {
          // Somebody ticked may have left meanwhile.
          await run(ticked.filter(id => others.some(p => p.id === id)))
          close()
        })}>
          Ask for approval
        </button>
      </div>
    </Question>
  )
}

function Add({ missing, ...of }: Of & { missing: Everybody }) {
  const id = useId()
  const [chosen, setChosen] = useState<string>()
  const person = missing.find(e => e.id === chosen) ?? missing[0]!
  return (
    <div className="field">
      <label htmlFor={id}>Add a person who does not report it</label>
      <div className="acts">
        <select id={id} value={person.id} onChange={e => setChosen(e.target.value)}>
          {missing.map(e => <option key={e.id} value={e.id}>{e.name ?? e.email}</option>)}
        </select>
        <Act run={() => letIn(of, person.id)}>Add</Act>
      </div>
    </div>
  )
}
