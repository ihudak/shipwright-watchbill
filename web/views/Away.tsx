import { when } from '../model/time.ts'

// Says that the server is away. It lies over the page, so that nothing moves when it comes and goes.
// since: the time of the wall that is still shown, if one is.
export const Away = ({ since, now }: { since?: string; now?: string }) => (
  <p className="away" role="status">
    The server does not answer.{' '}
    {since && now ? `This is how it was ${when(since, now)}.` : 'This page keeps trying.'}
  </p>
)
