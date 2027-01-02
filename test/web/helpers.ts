// What the tests of the pages share.
import { act } from '@testing-library/react'

// Stands in for the browser's own EventSource: opened, broken and told by the tests.
export class Stream extends EventTarget {
  static CLOSED = 2
  static all: Stream[] = []
  static get last() { return Stream.all.at(-1)! }
  readyState = 0
  url: string
  constructor(url: string) { super(); this.url = url; Stream.all.push(this) }
  close() { this.readyState = 2 }
  tell(event: string) { return act(async () => { this.dispatchEvent(new Event(event)) }) }
  open() { this.readyState = 1; return this.tell('open') }
  fail(readyState = 0) { this.readyState = readyState; return this.tell('error') }
}

// What an element says, with a space between two elements. Of a limit it is the whole sentence, and none of the
// shorter ones that the style shows where there is less room.
export function textOf(element: Element): string {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT,
    node => node.parentElement!.closest('.fit[aria-hidden]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  let text = ''
  for (let node = walker.nextNode(), last: Node | null = null; node; last = node, node = walker.nextNode())
    text += (last && last.parentNode !== node.parentNode ? ' ' : '') + node.nodeValue
  return text.replace(/\s+/g, ' ').trim()
}
