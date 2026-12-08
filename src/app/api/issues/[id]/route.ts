import { z } from 'zod'

import type { IssueDetail } from '@/server/api'
import { fail, issueFromParams, parseBody } from '@/server/respond'
import { getStore } from '@/server/store'
import { formatIssueId } from '../../../../../factory/store/issues'

export const dynamic = 'force-dynamic'

/** The issue, its activity and its jobs, for the side sheet. */
export const GET = async (
  _request: Request,
  ctx: RouteContext<'/api/issues/[id]'>,
) => {
  const issue = await issueFromParams(ctx.params)
  if (issue instanceof Response) return issue
  const store = getStore()
  return Response.json({
    issue,
    activity: store.listActivity(issue.id),
    jobs: store.listIssueJobs(issue.id),
  } satisfies IssueDetail)
}

const EditBody = z
  .object({
    title: z.string().trim().min(1, 'The title can’t be empty.').optional(),
    description: z.string().trim().optional(),
  })
  .strict()

/** Edits the title and description. Refused while the issue is in progress. */
export const PATCH = async (
  request: Request,
  ctx: RouteContext<'/api/issues/[id]'>,
) => {
  const issue = await issueFromParams(ctx.params)
  if (issue instanceof Response) return issue
  const patch = await parseBody(request, EditBody, 'Invalid edit.')
  if (patch instanceof Response) return patch
  const store = getStore()
  if (!store.editIssue(issue.id, patch)) {
    return fail(
      409,
      `${formatIssueId(issue.id)} is in progress. It can’t be edited until its job finishes.`,
    )
  }
  return Response.json(store.getIssue(issue.id))
}
