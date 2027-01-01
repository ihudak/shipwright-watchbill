// Which page is open: the path of the address, and nothing else.
import { type MouseEvent, type ReactNode, useSyncExternalStore } from 'react'

const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  addEventListener('popstate', listener)
  return () => {
    listeners.delete(listener)
    removeEventListener('popstate', listener)
  }
}

export const usePath = (): string => useSyncExternalStore(subscribe, () => location.pathname)

// Opens a page without loading anything. replace: Back does not return to the present one.
export function go(path: string, { replace = false } = {}): void {
  if (path === location.pathname) return
  if (replace) history.replaceState(null, '', path)
  else history.pushState(null, '', path)
  for (const listener of [...listeners]) listener()
}

export function Link({ to, children }: { to: string; children: ReactNode }) {
  const follow = (e: MouseEvent) => {
    // With one of these the browser opens a tab or a window, or downloads.
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    go(to)
  }
  return <a href={to} onClick={follow} aria-current={usePath() === to ? 'page' : undefined}>{children}</a>
}
