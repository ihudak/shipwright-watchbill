import type { FastifyPluginAsync } from 'fastify'
import { type Report, reportFault } from '../../contract/report.ts'
import { hearingOf } from '../access.ts'
import { HttpError } from '../errors.ts'
import { applyReport } from '../intake.ts'
import { requireKey } from '../keys.ts'
import { standsAs } from '../projects.ts'

// What the reporters send.
export const reportRoutes: FastifyPluginAsync = async (app) => {
  const { db, events, now } = app

  // 600 a minute: all containers of one AI-Containers group report with one key.
  app.post('/api/v1/report', { ...requireKey(600), bodyLimit: 1024 * 1024 }, async (req) => {
    const fault = reportFault(req.body)
    if (fault) throw new HttpError(400, fault.error, fault.field, fault.versions)
    const owner = req.keyOwner!
    const report = req.body as Report
    // Who is told: the owner, and by the projects that the report names and those of the sessions of
    // this reporter, as they are and as the report lists them. Another machine of the owner's is not
    // part of it.
    const theirs = db.prepare(`SELECT DISTINCT project FROM session WHERE person = ? AND project IS NOT NULL
      AND (reporter = ? OR id IN (SELECT value FROM json_each(?)))`)
      .all(owner, report.reporter.id, JSON.stringify(report.sessions.map(s => s.id)))
    const named = report.projects.map(p => standsAs(db, owner, p.id))
    const heard = hearingOf(db, [...named, ...theirs.map(row => row.project as string)], owner)
    const answer = applyReport(db, owner, report, now())
    if (!answer.stale) events.tell(new Set([owner, ...heard()]))
    return answer
  })
}
