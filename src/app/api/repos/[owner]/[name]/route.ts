import { z } from 'zod'

import { fail, messageOf, parseBody } from '@/server/respond'
import { getStore } from '@/server/store'
import { checkWriteAccess } from '../../../../../../factory/preflight'
import {
  pauseRepo,
  recheckAccess,
  removeRepo,
  resumeRepo,
} from '../../../../../../factory/repos'
import type { RepoRecord } from '../../../../../../factory/store/types'

export const dynamic = 'force-dynamic'

type Ctx = RouteContext<'/api/repos/[owner]/[name]'>

/** The registered repo the `[owner]/[name]` params name, or a 404 response. */
const repoFromParams = async (
  params: Ctx['params'],
): Promise<RepoRecord | Response> => {
  const { owner, name } = await params
  return getStore().getRepo(`${owner}/${name}`) ?? fail(404, 'No such repo.')
}

const ActionBody = z
  .object({ action: z.enum(['pause', 'resume', 'recheck']) })
  .strict()

/** Pauses or resumes the repo, or re-checks a disabled repo's write access. */
export const PATCH = async (request: Request, ctx: Ctx) => {
  const entry = await repoFromParams(ctx.params)
  if (entry instanceof Response) return entry
  const body = await parseBody(request, ActionBody, 'Invalid action.')
  if (body instanceof Response) return body
  const store = getStore()
  try {
    if (body.action === 'pause') {
      return Response.json(pauseRepo(store, entry.repo))
    }
    if (body.action === 'resume') {
      return Response.json(resumeRepo(store, entry.repo))
    }
    return Response.json(
      await recheckAccess({ store, checkWriteAccess }, entry.repo),
    )
  } catch (error) {
    return fail(409, messageOf(error))
  }
}

/** Unregisters the repo, unless it still has work. Its clone stays in the factory home. */
export const DELETE = async (_request: Request, ctx: Ctx) => {
  const entry = await repoFromParams(ctx.params)
  if (entry instanceof Response) return entry
  try {
    removeRepo(getStore(), entry.repo)
    return new Response(null, { status: 204 })
  } catch (error) {
    return fail(409, messageOf(error))
  }
}
