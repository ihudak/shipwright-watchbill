// A dialog over the page: the panel of a session, or a question.
import { type MouseEvent, type ReactNode, useEffect, useId, useRef } from 'react'

type DialogProps = { className: string; labelledBy?: string; close: () => void; children: ReactNode }

export function Dialog({ className, labelledBy, close, children }: DialogProps) {
  const box = useFocusInside(close)
  // On the press and not on the click, which also comes when text is marked past the dialog's edge.
  const closeBeside = (e: MouseEvent) => {
    if (e.target !== e.currentTarget) return
    e.preventDefault() // or the press would take the focus from where it goes back to
    close()
  }
  return (
    <div className="veil" onMouseDown={closeBeside}>
      <div className={className} role="dialog" aria-modal="true" aria-labelledby={labelledBy} tabIndex={-1} ref={box}>
        {children}
      </div>
    </div>
  )
}

// Keeps the focus inside while the dialog is open, and gives it back afterwards. It begins at the
// button marked data-first, else at the first one. Escape closes it.
function useFocusInside(close: () => void) {
  const box = useRef<HTMLDivElement>(null)
  const latest = useRef(close)
  useEffect(() => { latest.current = close })

  useEffect(() => {
    const before = document.activeElement
    const stops = () => [...box.current!.querySelectorAll<HTMLElement>('button, input, a[href]')]
    const first = box.current!.querySelector<HTMLElement>('[data-first]') ?? box.current!.querySelector('button')!
    first.focus()

    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') latest.current()
      if (e.key !== 'Tab') return
      const all = stops()
      const [first, last] = [all[0]!, all.at(-1)!]
      const at = all.indexOf(document.activeElement as HTMLElement)
      if (e.shiftKey ? at > 0 : at >= 0 && at < all.length - 1) return // the browser's own step stays inside
      e.preventDefault()
      ;(e.shiftKey ? last : first).focus()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      // What it was opened from may be gone.
      if (before instanceof HTMLElement && before.isConnected) before.focus()
      else document.querySelector('main')?.focus()
    }
  }, [])
  return box
}

// The harmless answer, which has the focus.
export const Cancel = ({ close }: { close: () => void }) =>
  <button type="button" data-first onClick={close}>Cancel</button>

export function Question({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const id = useId()
  return (
    <Dialog className="ask" labelledBy={id} close={close}>
      <h2 id={id}>{title}</h2>
      {children}
    </Dialog>
  )
}
