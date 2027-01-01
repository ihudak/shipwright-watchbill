import type { FastifyPluginAsync } from 'fastify'
import { type EpicCheck, isCheckAllowed } from '../../contract/report.ts'
import { hearingOf } from '../access.ts'
import { whoElse } from '../epiccheck.ts'
import { HttpError } from '../errors.ts'
import { requireKey } from '../keys.ts'

// What a command asks when it starts on an Epic.
export const epicCheckRoutes: FastifyPluginAsync = async (app) => {
  const { db, events, now, startedAt } = app

  app.post('/api/v1/epic-check', { ...requireKey(120), bodyLimit: 16 * 1024 }, async (req) => {
    if (!isCheckAllowed(req.body)) throw new HttpError(400, 'The check is not valid')
    const owner = req.keyOwner!
    const check = req.body as EpicCheck
    // A check can bring the person into the project: who hears of it is as for a report.
    const heard = hearingOf(db, [check.project.id], owner)
    const answer = whoElse(db, owner, check, now(), startedAt)
    events.tell(new Set([owner, ...heard()]))
    return answer
  })
}
