import type { FastifyPluginAsync } from 'fastify'
import { PassThrough } from 'node:stream'
import { whoSeesEach } from '../access.ts'
import { personOnly, presentSignIn, requirePerson } from '../signin.ts'
import { dismiss, readWall } from '../wall.ts'

// The wall, what tells a page to ask for it again, and dismissing a session.
export const wallRoutes: FastifyPluginAsync = async (app) => {
  const { db, events, now, startedAt } = app

  app.get('/api/v1/wall', personOnly, async req => readWall(db, requirePerson(req).id, now(), startedAt))

  // A HEAD request would open a stream that nobody reads.
  app.get('/api/v1/events', { ...personOnly, exposeHeadRoute: false }, async (req, reply) => {
    const stream = new PassThrough()
    events.open(requirePerson(req).id, presentSignIn(req), stream)
    // The connection ends with the stream, so that it holds no stop of the server up.
    return reply.headers({
      'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'close',
      'x-accel-buffering': 'no', // or a proxy such as nginx holds the events back
    }).send(stream)
  })

  app.post<{ Params: { id: string } }>('/api/v1/sessions/:id/dismiss', personOnly, async (req) => {
    const { id } = requirePerson(req)
    const { project } = dismiss(db, id, req.params.id, now(), startedAt)
    events.tell(whoSeesEach(db, [{ person: id, project }]))
    return { ok: true }
  })
}
