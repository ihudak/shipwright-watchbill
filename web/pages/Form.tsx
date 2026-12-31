// What the pages for people, keys, projects and the profile are made of: forms, buttons that act,
// questions, and texts to copy.
import { type ComponentProps, type FormEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { type ApiError, isAway } from '../api.ts'
import { Away } from '../views/Away.tsx'
import { Cancel, Question } from '../views/Dialog.tsx'

// Does one thing at a time. error: why the last one did not work.
export function useWork() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError>()
  const running = useRef(false) // known at once, and not with the next drawing
  async function work(task: () => Promise<unknown>): Promise<void> {
    if (running.current) return
    running.current = true
    setBusy(true)
    setError(undefined)
    try {
      await task()
    } catch (e) {
      setError(e as ApiError)
    }
    running.current = false
    setBusy(false)
  }
  return { busy, error, work }
}

export const Wrong = ({ id, children }: { id?: string; children: ReactNode }) =>
  <p id={id} className="wrong" role="alert">{children}</p>

// Why a page has not what it asked for.
export const Trouble = ({ error }: { error?: ApiError }) =>
  error && (isAway(error) ? <Away /> : <Wrong>{error.message}</Wrong>)

type Field = Omit<ComponentProps<'input'>, 'id' | 'name'> & { name: string; label: string; hint?: ReactNode }
export type Values = Record<string, string>

type FormProps = {
  fields: Field[]
  button: string
  send: (values: Values) => Promise<unknown> // false: nothing was done, and what was typed stays
  done?: string // what to say when it worked, where the page shows nothing else
  children?: ReactNode // between the fields and the button
}

// What was typed stays in the fields until it is sent, also where the page is drawn with other values.
export function Form({ fields, button, send, done, children }: FormProps) {
  const id = useId()
  const form = useRef<HTMLFormElement>(null)
  const { busy, error, work } = useWork()
  const [sent, setSent] = useState(0)
  const [said, setSaid] = useState(false)
  const typed = useRef(false) // since it was sent
  const wrong = fields.find(f => f.name === error?.field)?.name

  useEffect(() => {
    if (wrong) form.current!.querySelector<HTMLInputElement>(`[name="${wrong}"]`)!.focus()
  }, [error, wrong])
  // After the drawing with the new values, so that the fields then show what the server has.
  useEffect(() => { if (sent && !typed.current) form.current!.reset() }, [sent])

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const values = Object.fromEntries(new FormData(e.currentTarget)) as Values
    void work(async () => {
      typed.current = false
      setSaid(false)
      if (await send(values) === false) return
      setSent(n => n + 1)
      setSaid(true)
    })
  }
  function type() {
    typed.current = true
    setSaid(false)
  }
  // The server checks what is typed, in words of its own. The browser's would stand somewhere else.
  return (
    <form ref={form} onSubmit={submit} onInput={type} noValidate>
      {fields.map(({ name, label, hint, ...input }) => (
        <div key={name} className="field">
          <label htmlFor={`${id}${name}`}>{label}</label>
          <input {...input} id={`${id}${name}`} name={name} aria-invalid={wrong === name || undefined}
            aria-describedby={[hint && `${id}${name}-hint`, wrong === name && `${id}${name}-wrong`]
              .filter(Boolean).join(' ') || undefined} />
          {wrong === name && <Wrong id={`${id}${name}-wrong`}>{error!.message}</Wrong>}
          {hint && <p id={`${id}${name}-hint`} className="hint">{hint}</p>}
        </div>
      ))}
      {children}
      {error && !wrong && <Wrong>{error.message}</Wrong>}
      <div className="send">
        <button type="submit" className="main" aria-disabled={busy} data-sending={busy || undefined}>{button}</button>
        {done && <span role="status">{said && done}</span>}
      </div>
    </form>
  )
}

type ActProps = {
  children: string
  name?: string // where the text alone does not say whom or what it is about
  ask?: { title: string; action: string; text: ReactNode } // for what takes something away
  run: () => Promise<unknown>
  off?: boolean // there is nothing to do yet
}

// A button that does something at once, or asks first.
export function Act({ children, name, ask, run, off = false }: ActProps) {
  const [asked, setAsked] = useState(false)
  const { busy, error, work } = useWork()
  const button = useRef<HTMLButtonElement>(null)
  // Where it goes away while it has the focus, the page takes it.
  useLayoutEffect(() => {
    const here = button.current!
    return () => { if (here === document.activeElement) document.querySelector('main')?.focus() }
  }, [])
  return (
    <>
      <button type="button" ref={button} aria-label={name} aria-disabled={busy || off}
        data-sending={busy || undefined}
        onClick={() => {
          if (off) return
          if (ask) setAsked(true)
          else void work(run)
        }}>
        {children}
      </button>
      {error && <Wrong>{error.message}</Wrong>}
      {ask && asked && <Ask {...ask} run={run} close={() => setAsked(false)} />}
    </>
  )
}

type AskProps = NonNullable<ActProps['ask']> & {
  run: () => Promise<unknown>
  close: () => void
  ready?: boolean // false: what follows is not known yet, or not any more
}

// Asks before something is taken away: names what goes, and says what follows. text: words, or more.
export function Ask({ title, action, text, run, close, ready = true }: AskProps) {
  const { busy, error, work } = useWork()
  return (
    <Question title={title} close={close}>
      {typeof text === 'string' ? <p>{text}</p> : text}
      {error && <Wrong>{error.message}</Wrong>}
      <div className="answers">
        <Cancel close={close} />
        <button type="button" className="main" aria-disabled={busy || !ready} data-sending={busy || undefined}
          onClick={() => {
            if (ready) void work(async () => {
              await run()
              close()
            })
          }}>
          {action}
        </button>
      </div>
    </Question>
  )
}

const COPIED = 2000

// A text in full, and a button that copies it. what: such as "the link".
export function Copy({ text, what }: { text: string; what: string }) {
  const [state, setState] = useState<'copied' | 'by hand'>()
  const code = useRef<HTMLElement>(null)
  useEffect(() => {
    if (state !== 'copied') return
    const timer = setTimeout(() => setState(undefined), COPIED)
    return () => clearTimeout(timer)
  }, [state])
  async function copy() {
    try {
      // Over plain http from another machine a browser has no clipboard for a page.
      await navigator.clipboard.writeText(text)
      setState('copied')
    } catch {
      getSelection()?.selectAllChildren(code.current!)
      setState('by hand')
    }
  }
  return (
    <div className="copy">
      <code ref={code}>{text}</code>
      <button type="button" onClick={() => void copy()}>{state === 'copied' ? 'Copied' : `Copy ${what}`}</button>
      <p role="status">
        {state === 'copied' && <span className="unseen">Copied</span>}
        {state === 'by hand' && 'The browser does not let this page copy. The text is selected: copy it by hand.'}
      </p>
    </div>
  )
}

// For what the server says only once, a link or a key. It takes the focus, so that nobody misses it.
export function Once({ name, children }: { name: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { box.current!.focus() }, [])
  return <div className="once" role="group" aria-label={name} tabIndex={-1} ref={box}>{children}</div>
}

// What the server answers to a wish for a link. replaced: an earlier one worked until now.
export type NewLink = { link: string; replaced: boolean }

// lasts: how long the link works.
export const OnceLink = ({ name, link, replaced, lasts }: NewLink & { name: string; lasts: string }) => (
  <Once key={link} name={name}>
    <p><b>{name}</b></p>
    <Copy text={link} what="the link" />
    <p>
      The server sends no mail: pass the link on yourself. It works once, for {lasts}. It is shown only now.
      {replaced && ' An earlier link stops working.'}
    </p>
  </Once>
)
