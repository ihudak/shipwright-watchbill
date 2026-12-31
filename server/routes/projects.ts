import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import type { FastifyRequest } from 'fastify'
import { Type } from 'typebox'
import { hearingOf, holdersOf, mayManage } from '../access.ts'
import { HttpError } from '../errors.ts'
import { changeProject, forgetProject, listProjects, setStatus } from '../projects.ts'
import { only, personOnly, requirePerson } from '../signin.ts'

const ok = { ok: true }

const managersOnly = only((req: FastifyRequest) => {
  const person = requirePerson(req)
  if (!mayManage(req.server.db, person.id)) throw new HttpError(403, 'Only an admin may do this')
  return person
})

// The projects, and what the admins decide about them.
export const projectRoutes: FastifyPluginAsyncTypebox = async (app) => {
  const { db, events } = app
  // Makes an admin's change and tells of it. named: who hears besides, since their own wall changes.
  function changing(id: string, change: () => void, named: string[] = []): void {
    const heard = hearingOf(db, [id])
    change()
    events.tell(new Set([...named, ...heard()]))
  }

  app.get('/api/v1/projects', personOnly, async req => listProjects(db, requirePerson(req).id))

  app.put('/api/v1/projects/:id/people/:person', {
    ...managersOnly,
    schema: {
      params: Type.Object({ id: Type.String(), person: Type.String() }),
      body: Type.Object({
        status: Type.Enum(['member', 'removed']),
        keepKey: Type.Optional(Type.Boolean()),
      }, { additionalProperties: false }),
    },
  }, async (req) => {
    const { status, keepKey } = req.body
    const by = requirePerson(req).id
    const { id, person } = req.params
    changing(id, () => setStatus(db, id, person, status, { by, keepKey }), [person])
    return ok
  })

  app.patch('/api/v1/projects/:id', {
    ...managersOnly,
    schema: {
      params: Type.Object({ id: Type.String() }),
      body: Type.Object({
        acceptKeyOf: Type.Optional(Type.String()),
        approval: Type.Optional(Type.Union([Type.Literal('admin'), Type.Null()])),
        letIn: Type.Optional(Type.Array(Type.String())),
      }, { additionalProperties: false }),
    },
  }, async (req) => {
    const by = requirePerson(req).id
    changing(req.params.id, () => changeProject(db, req.params.id, req.body, by))
    return ok
  })

  app.delete<{ Params: { id: string } }>('/api/v1/projects/:id', managersOnly, async (req) => {
    const { id } = req.params
    changing(id, () => forgetProject(db, id), holdersOf(db, id)) // read before the rows go
    return ok
  })
}
