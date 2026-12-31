// The projects of the person who looks, and for admins who is in each and who waits.
import { type ReactNode, useEffect, useId, useState } from 'react'
import type { ListedPerson } from '../../server/people.ts'
import type { ListedProject, Outcome } from '../../server/projects.ts'
import { ApiError, call, type Me, useLive } from '../api.ts'
import { isPrivate } from '../model/project.ts'
import { Cancel, Question } from '../views/Dialog.tsx'
import { Face } from '../views/Person.tsx'
import { Sign } from '../views/State.tsx'
import { listed } from '../views/words.ts'
import { Act, Ask, Trouble, useWork, Wrong } from './Form.tsx'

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
  if (status === 'pending') return 'You wait to be let in. Until then your sessions of it are shown to you alone.'
  if (status === 'removed') return 'An admin removed you. Your sessions of it are shown to you alone.'
  return 'You are not in it. You see it as an admin.'
}

type Of = { project: ListedProject; reload: () => Promise<void> }
type ManagedProps = Of & { people: InProject[]; approval: Outcome['approval']['after']; everybody: Everybody }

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
                <Try {...of} name={`Refuse ${nameOf(p)}`} change={remove(project, p)}
                  title={`Refuse ${nameOf(p)}?`} text={outcome => <Follows outcome={outcome} />}>
                  Refuse
                </Try>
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
              <Try {...of} name={`Accept ${nameOf(p)}'s key`} change={acceptKey(project, p)}
                title={`Accept ${nameOf(p)}'s key?`} text={outcome => <Follows outcome={outcome} about={p} />}>
                Accept their key
              </Try>
            )}
            {p.status === 'removed' ? <LetIn {...of} p={p}>Let back in</LetIn> : (
              <Try {...of} name={`Remove ${nameOf(p)}`} change={remove(project, p)}
                title={`Remove ${nameOf(p)} from ${titleOf(project)}?`} text={outcome => (
                  <>
                    <Follows outcome={outcome} />
                    <p>
                      Nobody else sees their sessions of it any more. They do not come back by reporting it: an admin has
                      to let them back in.
                    </p>
                  </>
                )}>
                Remove
              </Try>
            )}
          </Row>
        ))}
      </ul>
      {!others.length && <p className="note">Nobody is in it.</p>}
      {missing.length > 0 && <Add {...of} missing={missing} />}
      <div className="last">
        <Try {...of} change={{ method: 'DELETE', path: pathOf(project) }} title={`Forget ${titleOf(project)}?`}
          text={outcome => (
            <>
              <p>Its name, its key and who is in it go. Its sessions are then shown to their owners alone.</p>
              <Follows outcome={outcome} />
              <p>Whoever reports it next waits until you let them in, except admins of this server. People you removed stay removed.</p>
            </>
          )}>
          Forget this project
        </Try>
      </div>
    </>
  )
}

// What an admin can have the server do to a project. With the same words it is asked first what would
// follow, so that nothing on this page has to know the rules.
type Change = { method: 'PUT' | 'PATCH' | 'DELETE'; path: string; body?: object }
const make = ({ method, path, body }: Change) => call(method, path, body)
const tryOut = ({ method, path, body }: Change) => call<Outcome>(method, `${path}?trial=1`, body)

const pathOf = (project: ListedProject) => `/projects/${encodeURIComponent(project.id)}` // a report can name it anything
const letIn = (project: ListedProject, person: string, more?: { keepKey: true }): Change =>
  ({ method: 'PUT', path: `${pathOf(project)}/people/${person}`, body: { status: 'member', ...more } })
const remove = (project: ListedProject, p: InProject): Change =>
  ({ method: 'PUT', path: `${pathOf(project)}/people/${p.id}`, body: { status: 'removed' } })
const decide = (project: ListedProject, body: object): Change => ({ method: 'PATCH', path: pathOf(project), body })
const acceptKey = (project: ListedProject, p: InProject) => decide(project, { acceptKeyOf: p.id })

const isRefused = (error: unknown) => error instanceof ApiError && error.status === 409

// What the server found, and for which state of the project it did.
type Found = { project: ListedProject; outcome?: Outcome; error?: ApiError }

// What would follow from a change now. The server is asked again whenever the project is, since others
// change it too. ready: found is of the project as it is shown. Until then the question has no answer.
function useTrial(change: Change, project: ListedProject, first?: Found) {
  const what = JSON.stringify(change)
  const [known, setKnown] = useState<Found & { what: string } | undefined>(first && { ...first, what })
  const fresh = known?.what === what && known.project === project
  useEffect(() => {
    if (fresh) return
    let ended = false
    const settle = (found: Omit<Found, 'project'>) => { if (!ended) setKnown({ ...found, what, project }) }
    tryOut(JSON.parse(what)).then(outcome => settle({ outcome }), error => settle({ error }))
    return () => { ended = true }
  }, [fresh, what, project])
  return { found: known, ready: fresh && known.outcome !== undefined }
}

const APPROVAL_AFTER = {
  admin: 'From then on joining needs an admin.',
  off: 'From then on whoever reports the project\'s key is in, unless they were removed.',
  undecided: 'The approval is then undecided, and no longer switched off.',
}

type FollowsProps = {
  outcome: Outcome
  about?: { id: string; name: string | null } // who is let in, or whose key it is. Says too where it is for them alone
  nobody?: string // what to say where nobody comes, waits or goes
}

// What the server found, in words.
function Follows({ outcome: { approval, key, changes }, about, nobody }: FollowsProps) {
  // The names of all of whom it is so, and then one or more, as there are one or more of them.
  const who = (one: string, more: string, is: (c: Outcome['changes'][number]) => boolean) => {
    const names = changes.filter(is).map(nameOf)
    return names.length > 0 && `${listed(names)} ${names.length === 1 ? one : more}`
  }
  const waits = who('waits', 'wait', c => c.after === 'pending')
  const stays = who('stays', 'stay', c => c.after === 'removed' && c.before === 'pending')
  // Without the need for an admin, the key is the way back in: unless a report ends that first.
  const again = changes.filter(c => c.after === 'pending').length > 1
    ? 'Each gets in again by reporting this key' : 'Reporting this key gets them in again'
  const until = approval.after === 'admin' ? ' from then on, until an admin lets them in.'
    : ` from then on. ${again}, unless a report says that joining needs an admin.`
  const sentences = [
    about && key === 'new' && `${nameOf(about)}'s key becomes the project's.`,
    who('comes in.', 'come in.', c => c.after === 'member'),
    waits && waits + until,
    who('no longer sees what the others do in it.', 'no longer see what the others do in it.',
      c => c.after === 'removed' && c.before === 'member' && !c.stillSees),
    who('is an admin of this server and still sees it.', 'are admins of this server and still see it.', c => c.stillSees),
    stays && `${stays} out, also when they report it again, until an admin lets them in.`,
    who('is no longer in it.', 'are no longer in it.', c => c.after === null && c.before === 'member'),
    who('no longer waits, and is not let in.', 'no longer wait, and are not let in.', c => c.after === null && c.before === 'pending'),
    !changes.length && nobody,
    about && changes.every(c => c.id === about.id) && 'Nobody else comes in, and nobody else who is in has to wait.',
    approval.before !== approval.after && APPROVAL_AFTER[approval.after ?? 'undecided'],
  ]
  return <p>{sentences.filter(Boolean).join(' ')}</p>
}

type TryProps = Of & {
  children: string
  name?: string // where the text alone does not say whom it is about
  change: Change
  title: string
  text: (outcome: Outcome) => ReactNode
  atOnce?: (outcome: Outcome) => boolean // whether it needs no question
  refused?: () => void // what to do in place of saying that the server refuses it
  off?: boolean // there is nothing to do yet
}

// A button for a change. The server tries it out first, and the question says what would follow.
function Try({ project, reload, children, name, change, title, text, atOnce, refused, off }: TryProps) {
  const [first, setFirst] = useState<Found>()
  if (off && first) setFirst(undefined)
  const run = async () => {
    try {
      const outcome = await tryOut(change)
      if (!atOnce?.(outcome)) return setFirst({ project, outcome })
      await make(change)
      await reload()
    } catch (error) {
      if (!refused || !isRefused(error)) throw error
      refused()
    }
  }
  return (
    <>
      <Act name={name} run={run} off={off}>{children}</Act>
      {first && (
        <AskFirst project={project} reload={reload} change={change} first={first} title={title} action={children}
          text={text} close={() => setFirst(undefined)} />
      )}
    </>
  )
}

type AskFirstProps = Of & Pick<TryProps, 'change' | 'title' | 'text'> & { first: Found; action: string; close: () => void }

function AskFirst({ project, reload, change, first, text, ...ask }: AskFirstProps) {
  const { found, ready } = useTrial(change, project, first)
  return (
    <Ask {...ask} ready={ready} run={() => make(change).then(() => void reload())} text={
      found?.outcome ? text(found.outcome) : found?.error && <Wrong>{found.error.message}</Wrong>
    } />
  )
}

const hasOtherKey = (p: InProject) => p.status === 'member' && p.hasKey && !p.keyMatches

function Row({ p, children }: { p: InProject; children: ReactNode }) {
  const facts = [
    p.status === 'removed' && 'removed',
    p.letIn && 'let in by an admin',
    p.admin && 'an admin of the server',
    p.status === 'member' && !p.letIn && !p.admin && 'in by the key',
    p.reportedName === null ? 'has not reported it'
      : !p.hasKey ? 'reported no key' : p.keyMatches ? 'key fits' : 'key does not fit',
    p.reportedName !== null && `calls it “${p.reportedName}”`,
  ]
  return (
    <li>
      <div>
        <Face name={nameOf(p)}><b>{nameOf(p)}</b></Face>
        <p className="hint">{facts.filter(Boolean).join(' · ')}</p>
        {hasOtherKey(p) && <Sign sign="!" color="needs-you"><span>Has another key</span></Sign>}
      </div>
      <div className="acts">{children}</div>
    </li>
  )
}

// Whether letting this person in changes nothing else. Then there is nothing to ask.
const movesOnly = (person: string) => ({ approval, key, changes }: Outcome) =>
  approval.before === approval.after && key === 'same' && changes.every(c => c.id === person)

// Lets in who waits, and back in who was removed. Where their key is another than the project's, the
// server asks what is to become of it, and so does this.
function LetIn({ p, children, ...of }: Of & { p: InProject; children: string }) {
  const [other, setOther] = useState(false)
  if (other && p.keyMatches) setOther(false) // they have reported the right one meanwhile
  return (
    <>
      <Try {...of} name={`${children} ${nameOf(p)}`} change={letIn(of.project, p.id)} atOnce={movesOnly(p.id)}
        refused={() => setOther(true)} title={`${children} ${nameOf(p)}?`}
        text={outcome => <Follows outcome={outcome} about={p} />}>
        {children}
      </Try>
      {other && <OtherKey {...of} p={p} close={() => setOther(false)} />}
    </>
  )
}

function OtherKey({ p, close, project, reload }: Of & { p: InProject; close: () => void }) {
  const accept = acceptKey(project, p)
  const keep = letIn(project, p.id, { keepKey: true })
  const accepting = useTrial(accept, project)
  const keeping = useTrial(keep, project)
  const { busy, error, work } = useWork()
  const [sent, setSent] = useState<string>() // which of the two
  if (!accepting.found || !keeping.found) return null

  const option = (action: string, change: Change, { found, ready }: ReturnType<typeof useTrial>) => (
    <div className="option">
      <button type="button" aria-disabled={busy || !ready} data-sending={(busy && sent === action) || undefined}
        onClick={() => {
          if (!ready || busy) return
          setSent(action)
          void work(async () => {
            await make(change)
            close()
            void reload()
          })
        }}>
        {action}
      </button>
      {found!.outcome ? <Follows outcome={found!.outcome} about={p} /> : <Wrong>{found!.error!.message}</Wrong>}
    </div>
  )
  return (
    <Question title={`Let in ${nameOf(p)} with another key?`} close={close}>
      <p>The key that {nameOf(p)} reported is not the project's.</p>
      {error && <Wrong>{error.message}</Wrong>}
      {/* The server does not accept everybody's key, such as that of somebody who was removed. */}
      {!isRefused(accepting.found.error) && option('Accept their key', accept, accepting)}
      {option("Let in, keep the project's key", keep, keeping)}
      <div className="answers"><Cancel close={close} /></div>
    </Question>
  )
}

const APPROVAL = {
  admin: 'Joining needs an admin. The key alone lets nobody in.',
  off: "An admin switched the approval off. Whoever reports the project's key is in, unless they were removed. This "
    + 'ends when an admin accepts another key.',
  undecided: "Not decided. Whoever reports the project's key is in, unless they were removed. This ends when somebody "
    + 'who is in, or who comes with this key and was not removed, reports that joining needs an admin.',
}

function Approval({ people, approval, ...of }: Of & Pick<ManagedProps, 'people' | 'approval'>) {
  const [asking, setAsking] = useState(false)
  return (
    <>
      <p>{APPROVAL[approval ?? 'undecided']}</p>
      <div className="acts">
        {approval === 'admin' ? (
          <Try {...of} change={decide(of.project, { approval: null })}
            title={`Switch the approval off for ${titleOf(of.project)}?`}
            text={outcome => <Follows outcome={outcome} nobody="Nobody who waits comes in by this." />}>
            Switch the approval off
          </Try>
        ) : <button type="button" onClick={() => setAsking(true)}>Ask for approval</button>}
      </div>
      {asking && <AskForApproval {...of} people={people} close={() => setAsking(false)} />}
    </>
  )
}

// Who would have to wait can be ticked and stays. Nobody is ticked at first, so that nobody stays by
// oversight.
function AskForApproval({ project, people, reload, close }: Of & { people: InProject[]; close: () => void }) {
  const [ticked, setTicked] = useState<string[]>([])
  const change = (stays: string[]) => decide(project, { approval: 'admin', letIn: stays })
  const base = useTrial(change([]), project)
  const movable = (base.found?.outcome?.changes ?? []).filter(c => c.after === 'pending')
  const stays = movable.map(c => c.id).filter(id => ticked.includes(id)) // somebody ticked may have left meanwhile
  const chosen = useTrial(change(stays), project)
  if (!base.found || !chosen.found) return null

  const error = base.found.error ?? chosen.found.error
  const safe = people.filter(p => p.status === 'member' && !movable.some(c => c.id === p.id)).map(nameOf)
  const tick = (id: string) => setTicked(all => all.includes(id) ? all.filter(one => one !== id) : [...all, id])
  return (
    <Ask title={`Ask for approval in ${titleOf(project)}?`} action="Ask for approval" ready={base.ready && chosen.ready}
      run={() => make(change(stays)).then(() => void reload())} close={close} text={error ? <Wrong>{error.message}</Wrong> : (
        <>
          {movable.length > 0 && (
            <fieldset>
              <legend>Tick who stays:</legend>
              {movable.map(c => (
                <label key={c.id} className="choice">
                  <input type="checkbox" checked={ticked.includes(c.id)} onChange={() => tick(c.id)} />
                  <span>{nameOf(c)}</span>
                </label>
              ))}
            </fieldset>
          )}
          {safe.length > 0 && <p>{listed(safe)} {safe.length === 1 ? 'stays' : 'stay'} in any case.</p>}
          <Follows outcome={chosen.found.outcome!} nobody="Nobody who is in has to wait." />
        </>
      )} />
  )
}

function Add({ missing, ...of }: Of & { missing: Everybody }) {
  const id = useId()
  const [chosen, setChosen] = useState('')
  const person = missing.find(e => e.id === chosen) // nobody takes the place of who left the list
  return (
    <div className="field">
      <label htmlFor={id}>Add a person who does not report it</label>
      <div className="acts">
        <select id={id} value={person?.id ?? ''} onChange={e => setChosen(e.target.value)}>
          <option value="">Choose a person</option>
          {missing.map(e => <option key={e.id} value={e.id}>{e.name ?? e.email}</option>)}
        </select>
        <Try {...of} off={!person} change={letIn(of.project, chosen)} atOnce={movesOnly(chosen)}
          title={`Add ${person?.name ?? person?.email}?`} text={outcome => <Follows outcome={outcome} about={person} />}>
          Add
        </Try>
      </div>
    </div>
  )
}
