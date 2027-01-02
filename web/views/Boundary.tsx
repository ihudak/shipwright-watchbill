// What stands there when a page cannot be drawn, such as one that is older than the server.
import { Component, type ReactNode } from 'react'
import { cannotGoOn, page } from '../fresh.ts'

export class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override componentDidCatch() {
    cannotGoOn()
  }

  override render() {
    if (!this.state.failed) return this.props.children
    return (
      <main className="alone" tabIndex={-1}>
        <h1>Watchbill</h1>
        <section className="box">
          <p role="alert">This page cannot go on. Where the server was updated, loading the page anew helps.</p>
          <div className="send"><button type="button" className="main" onClick={() => page.reload()}>Load the page anew</button></div>
        </section>
      </main>
    )
  }
}
