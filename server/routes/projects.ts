import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import type { FastifyRequest } from 'fastify'
import { Type } from 'typebox'
import { hearingOf, holdersOf, mayManage } from '../access.ts'
import { HttpError } from '../errors.ts'
import { changeProject, forgetProject, listProjects, type Outcome, setStatus } from '../projects.ts'
import { only, personOnly, requirePerson } from '../signin.ts'

const ok = { ok: true }

const managersOnly = only((req: FastifyRequest) => {
  const person = requirePerson(req)
  if (!mayManage(req.server.db, person.id)) throw new HttpError(403, 'Only an admin may do this')
  return person
})

// ?trial=1 asks what a change would do. Anything else there is refused: whoever meant a trial must not
// make the change.
const querystring = Type.Object({ trial: Type.Optional(Type.Literal('1')) }, { additionalProperties: false })

// The projects, and what the admins decide about them.
export const projectRoutes: FastifyPluginAsyncTypebox = async (app) => {
  const { db, events } = app
  // Makes an admin's change and tells of it, or answers what it would do. named: who hears besides, since
  // their own wall changes.
  function changing(
    { id, trial }: { id: string; trial?: '1' }, change: (trial: boolean) => Outcome, named: string[] = [],
  ): Outcome | typeof ok {
    if (trial) return change(true)
    const heard = hearingOf(db, [id])
    change(false)
    events.tell(new Set([...named, ...heard()]))
    return ok
  }

  app.get('/api/v1/projects', personOnly, async req => listProjects(db, requirePerson(req).id))

  app.put('/api/v1/projects/:id/people/:person', {
    ...managersOnly,
    schema: {
      params: Type.Object({ id: Type.String(), person: Type.String() }),
      querystring,
      body: Type.Object({
        status: Type.Enum(['member', 'removed']),
        keepKey: Type.Optional(Type.Boolean()),
      }, { additionalProperties: false }),
    },
  }, async (req) => {
    const { status, keepKey } = req.body
    const by = requirePerson(req).id
    const { id, person } = req.params
    return changing({ id, ...req.query }, trial => setStatus(db, id, person, status, { by, keepKey, trial }), [person])
  })

  app.patch('/api/v1/projects/:id', {
    ...managersOnly,
    schema: {
      params: Type.Object({ id: Type.String() }),
      querystring,
      body: Type.Object({
        acceptKeyOf: Type.Optional(Type.String()),
        approval: Type.Optional(Type.Union([Type.Literal('admin'), Type.Null()])),
        letIn: Type.Optional(Type.Array(Type.String())),
      }, { additionalProperties: false }),
    },
  }, async (req) => {
    const by = requirePerson(req).id
    const { id } = req.params
    return changing({ id, ...req.query }, trial => changeProject(db, id, req.body, by, trial))
  })

  app.delete('/api/v1/projects/:id', {
    ...managersOnly,
    schema: { params: Type.Object({ id: Type.String() }), querystring },
  }, async (req) => {
    const { id } = req.params
    const holders = holdersOf(db, id) // read before the rows go
    return changing({ id, ...req.query }, trial => forgetProject(db, id, trial), holders)
  })
}
