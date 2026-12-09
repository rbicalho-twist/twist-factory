import { z } from 'zod'

import { fail, issueFromParams, parseBody } from '@/server/respond'
import { getStore } from '@/server/store'
import {
  formatIssueId,
  ISSUE_STATUSES,
  PR_STATUSES,
} from '../../../../../../factory/store/issues'
import type { IssueStatus } from '../../../../../../factory/store/types'

export const dynamic = 'force-dynamic'

const Status = z.enum(ISSUE_STATUSES as [IssueStatus, ...IssueStatus[]])

const StatusBody = z.object({ from: Status, to: Status }).strict()

/**
 * Compare-and-set: moves the issue to `to` only if it is still `from`. A
 * lost race answers 409, so the sheet says so and refreshes. Only jobs move
 * issues into or out of `in-progress`, and only the PR poll moves them into
 * `in-review` or `human-review`.
 */
export const PUT = async (
  request: Request,
  ctx: RouteContext<'/api/issues/[id]/status'>,
) => {
  const issue = await issueFromParams(ctx.params)
  if (issue instanceof Response) return issue
  const body = await parseBody(request, StatusBody, 'Invalid status.')
  if (body instanceof Response) return body
  const { from, to } = body
  const name = formatIssueId(issue.id)
  if (from === 'in-progress') {
    return fail(
      409,
      `${name} is in progress. Its status can’t change until its job finishes.`,
    )
  }
  if (to === 'in-progress') {
    // With no job holding it, nothing would ever move it out again.
    return fail(409, 'Only a job can take an issue in progress.')
  }
  if (PR_STATUSES.has(to)) {
    // The PR poll would undo it on its next tick, to match the PR.
    return fail(409, `Only its PR moves an issue to \`${to}\`.`)
  }
  const store = getStore()
  if (!store.setIssueStatus(issue.id, from, to)) {
    const now = store.getIssue(issue.id)?.status
    return fail(
      409,
      `${name} changed underneath you: it is now \`${now}\`, not \`${from}\`. Refreshed.`,
    )
  }
  return Response.json(store.getIssue(issue.id))
}
