import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import { Type } from 'typebox'
import { createKey, listKeys, revokeKey } from '../keys.ts'
import { nameFrom } from '../people.ts'
import { nameOrNull, personOnly, requirePerson } from '../signin.ts'

// A person's own API keys.
export const keyRoutes: FastifyPluginAsyncTypebox = async (app) => {
  const { db, now } = app

  app.get('/api/v1/keys', personOnly, async req => listKeys(db, requirePerson(req).id))

  app.post('/api/v1/keys', {
    ...personOnly,
    schema: { body: Type.Object({ name: nameOrNull }, { additionalProperties: false }) },
  }, async req => createKey(db, requirePerson(req).id, nameFrom(req.body.name), now()))

  app.delete<{ Params: { id: string } }>('/api/v1/keys/:id', personOnly, async (req) => {
    revokeKey(db, requirePerson(req).id, req.params.id, now())
    return { ok: true }
  })
}
