import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import { Type } from 'typebox'
import { adminsOf, hearingOfPerson } from '../access.ts'
import { tx } from '../db.ts'
import {
  acceptInvitation, createInvitation, createReset, emailFrom, greyDays, hasOpenReset, linkFor, listPeople,
  openInvitations, openLink, PASSWORD, removeInvitation, removePerson, setAdmin, setGreyDays, setTeam, teamOn, textOrNull,
} from '../people.ts'
import { adminOnly, createSignIn, FEW_TRIES, nameOrNull, requireAdmin, setSignInCookie } from '../signin.ts'

// People, invitations, resets, and the settings of the server.
export const peopleRoutes: FastifyPluginAsyncTypebox = async (app) => {
  const { db, config, events, now } = app
  function changing(id: string, change: () => void): void {
    const heard = hearingOfPerson(db, id)
    change()
    events.tell(heard())
  }
  const settings = () => ({ team: teamOn(db), greyDays: greyDays(db) })

  app.get('/api/v1/people', adminOnly, async () => ({ people: listPeople(db), invitations: openInvitations(db, now()) }))

  // replaced, here and of a reset: an earlier link worked until now.
  app.post('/api/v1/invitations', {
    ...adminOnly,
    schema: {
      body: Type.Object({
        email: Type.String({ maxLength: 254 }),
        name: Type.Optional(nameOrNull),
      }, { additionalProperties: false }),
    },
  }, async (req) => {
    const to = { email: emailFrom(req.body.email), name: textOrNull(req.body.name ?? null) }
    const replaced = openInvitations(db, now()).some(i => i.email === to.email)
    return { link: linkFor(config, createInvitation(db, to, requireAdmin(req).id, now())), replaced }
  })

  app.delete<{ Params: { id: string } }>('/api/v1/invitations/:id', adminOnly, async (req) => {
    removeInvitation(db, req.params.id)
    return { ok: true }
  })

  app.post<{ Params: { id: string } }>('/api/v1/people/:id/reset', adminOnly, async (req) => {
    const { id } = req.params
    const replaced = hasOpenReset(db, id, now())
    return { link: linkFor(config, createReset(db, id, requireAdmin(req).id, now())), replaced }
  })

  app.patch('/api/v1/people/:id', {
    ...adminOnly,
    schema: {
      params: Type.Object({ id: Type.String() }),
      body: Type.Object({ admin: Type.Boolean() }, { additionalProperties: false }),
    },
  }, async (req) => {
    changing(req.params.id, () => setAdmin(db, req.params.id, req.body.admin))
    return { ok: true }
  })

  app.delete<{ Params: { id: string } }>('/api/v1/people/:id', adminOnly, async (req) => {
    changing(req.params.id, () => removePerson(db, req.params.id))
    return { ok: true }
  })

  app.get('/api/v1/settings', adminOnly, async () => settings())

  app.put('/api/v1/settings', {
    ...adminOnly,
    schema: {
      body: Type.Object({
        team: Type.Optional(Type.Boolean()),
        greyDays: Type.Optional(Type.Integer({ minimum: 1, maximum: 30 })),
      }, { additionalProperties: false }),
    },
  }, async (req) => {
    const { team, greyDays: days } = req.body
    tx(db, () => {
      if (team !== undefined) setTeam(db, team)
      if (days !== undefined) setGreyDays(db, days)
    })
    return settings()
  })

  // Opening a link changes nothing, so that what looks at links before a person does cannot use it up.
  app.get<{ Params: { token: string } }>('/api/v1/invitations/:token', async (req) => {
    const { kind, email, name } = openLink(db, req.params.token, now())
    return { kind, email, name: name ?? undefined }
  })

  app.post('/api/v1/invitations/:token', {
    config: FEW_TRIES,
    schema: {
      params: Type.Object({ token: Type.String() }),
      body: Type.Object({
        name: Type.Optional(nameOrNull),
        password: Type.String(PASSWORD),
        revokeKeys: Type.Optional(Type.Boolean()),
      }, { additionalProperties: false }),
    },
  }, async (req, reply) => {
    const { name, password, revokeKeys } = req.body
    const person = await acceptInvitation(db, req.params.token, { password }, name ?? undefined, now(), revokeKeys)
    setSignInCookie(reply, createSignIn(db, person.id, now()))
    events.tell(adminsOf(db)) // their page of people changes
    return { ok: true, admin: person.admin } // what the page says after a reset depends on the role
  })
}
