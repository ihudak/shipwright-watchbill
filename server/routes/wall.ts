import type { FastifyPluginAsync } from 'fastify'
import { PassThrough } from 'node:stream'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { whoSeesEach } from '../access.ts'
import { personOnly, presentSignIn, requirePerson } from '../signin.ts'
import { dismiss, readWall } from '../wall.ts'

const gzipped = promisify(gzip) // beside the server's own thread

// Whether a caller takes an answer that is compressed: "br, gzip;q=0.5". With q=0 it says that it does not.
function takesGzip(header = ''): boolean {
  const weights = new Map(header.toLowerCase().split(',').map((part): [string, number] => {
    const [name, ...rest] = part.split(';').map(word => word.trim())
    return [name!, Number(rest.find(word => word.startsWith('q='))?.slice(2) ?? 1)]
  }))
  return (weights.get('gzip') ?? weights.get('*') ?? 0) > 0
}

// The wall, what tells a page to ask for it again, and dismissing a session.
export const wallRoutes: FastifyPluginAsync = async (app) => {
  const { db, events, now } = app

  // Each open page asks for it again at every change, and much of it is the same words.
  app.get('/api/v1/wall', personOnly, async (req, reply) => {
    const wall = JSON.stringify(readWall(db, requirePerson(req).id, now(), app.startedAt))
    reply.type('application/json; charset=utf-8').header('vary', 'accept-encoding')
    if (!takesGzip(req.headers['accept-encoding'] as string | undefined)) return reply.send(wall)
    const small = await gzipped(wall)
    return reply.header('content-encoding', 'gzip').send(small)
  })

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
    const { project } = dismiss(db, id, req.params.id, now(), app.startedAt)
    events.tell(whoSeesEach(db, [{ person: id, project }]))
    return { ok: true }
  })
}
