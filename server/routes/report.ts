import type { FastifyPluginAsync } from 'fastify'
import { isAllowed, type Report } from '../../contract/report.ts'
import { HttpError } from '../errors.ts'
import { applyReport } from '../intake.ts'
import { requireKey } from '../keys.ts'

// What the reporters send.
export const reportRoutes: FastifyPluginAsync = async (app) => {
  const { db, now } = app

  app.post('/api/v1/report', { ...requireKey, bodyLimit: 1024 * 1024 }, async (req) => {
    if (!isAllowed(req.body)) throw new HttpError(400, 'The report is not valid')
    return applyReport(db, req.keyOwner!, req.body as Report, now())
  })
}
