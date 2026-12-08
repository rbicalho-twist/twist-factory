import { fail, issueFromParams } from '@/server/respond'
import { getStore } from '@/server/store'
import { repoProblem } from '../../../../../../factory/commands'
import {
  runNowPayload,
  specProblem,
} from '../../../../../../factory/store/issues'

export const dynamic = 'force-dynamic'

/**
 * "Run now": queues a `run-job` command for the issue, which the daemon picks
 * up on its next tick and checks again before running.
 */
export const POST = async (
  _request: Request,
  ctx: RouteContext<'/api/issues/[id]/run'>,
) => {
  const issue = await issueFromParams(ctx.params)
  if (issue instanceof Response) return issue
  const store = getStore()
  const problem = repoProblem(issue.repo, store.getRepo(issue.repo))
  if (problem !== null) return fail(409, problem)
  const payload = runNowPayload(issue)
  if (typeof payload === 'string') return fail(409, payload)
  // A queued child runs its spec, which must itself be waiting as a spec.
  if (payload.kind === 'spec' && payload.issue !== issue.id) {
    const parent = payload.issue
    const problem =
      parent === undefined
        ? null
        : specProblem(issue.repo, parent, store.getIssue(parent))
    if (problem !== null) return fail(409, problem)
  }
  return Response.json(
    store.enqueueCommand({ kind: 'run-job', repo: issue.repo, payload }),
    { status: 201 },
  )
}
