import type { FastifyPluginAsync } from 'fastify'
import { isAllowed, type Report } from '../../contract/report.ts'
import { HttpError } from '../errors.ts'
import { audience, sessionProjects } from '../events.ts'
import { applyReport } from '../intake.ts'
import { requireKey } from '../keys.ts'

// What the reporters send.
export const reportRoutes: FastifyPluginAsync = async (app) => {
  const { db, events, now } = app

  app.post('/api/v1/report', { ...requireKey, bodyLimit: 1024 * 1024 }, async (req) => {
    if (!isAllowed(req.body)) throw new HttpError(400, 'The report is not valid')
    const owner = req.keyOwner!
    const report = req.body as Report
    // Who is told: the members of the projects that the report names, or that the owner's sessions were
    // or are in.
    const named = report.projects.map(p => p.id)
    const who = () => audience(db, [owner], [...named, ...sessionProjects(db, owner)])
    const before = who()
    const answer = applyReport(db, owner, report, now())
    if (!answer.stale) events.tell(new Set([...before, ...who()]))
    return answer
  })
}
