// Who belongs to which project.
import type { CheckedProject, ProjectStatus } from '../contract/report.ts'
import type { Db } from './db.ts'

// The person's status in the project that they report or ask about. It opens no transaction: the
// caller has one. Until the rules on joining are here, everybody is a member.
export function resolveProject(
  _db: Db, _person: string, _ref: CheckedProject & { was?: string; servers?: string[] }, _now: number,
): ProjectStatus {
  return 'member'
}
