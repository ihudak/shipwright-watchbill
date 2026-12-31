import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import { Type } from 'typebox'
import { changeProject, forgetProject, listProjects, setStatus } from '../projects.ts'
import { adminOnly, personOnly, requirePerson } from '../signin.ts'

const ok = { ok: true }

// The projects, and what the admins decide about them.
export const projectRoutes: FastifyPluginAsyncTypebox = async (app) => {
  const { db } = app

  app.get('/api/v1/projects', personOnly, async req => listProjects(db, requirePerson(req).id))

  app.put('/api/v1/projects/:id/people/:person', {
    ...adminOnly,
    schema: {
      params: Type.Object({ id: Type.String(), person: Type.String() }),
      body: Type.Object({ status: Type.Enum(['member', 'removed']) }, { additionalProperties: false }),
    },
  }, async (req) => {
    setStatus(db, req.params.id, req.params.person, req.body.status)
    return ok
  })

  app.patch('/api/v1/projects/:id', {
    ...adminOnly,
    schema: {
      params: Type.Object({ id: Type.String() }),
      body: Type.Object({
        approval: Type.Optional(Type.Union([Type.Literal('admin'), Type.Null()])),
        acceptKeyOf: Type.Optional(Type.String()),
      }, { additionalProperties: false }),
    },
  }, async (req) => {
    changeProject(db, req.params.id, req.body)
    return ok
  })

  app.delete<{ Params: { id: string } }>('/api/v1/projects/:id', adminOnly, async (req) => {
    forgetProject(db, req.params.id)
    return ok
  })
}
