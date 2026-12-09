import type { NextRequest } from 'next/server'

import { z } from 'zod'

import type { ManagedRepo, RepoOption, SelectableRepo } from '@/server/api'
import { fail, messageOf, parseBody } from '@/server/respond'
import { getStore } from '@/server/store'
import { checkWriteAccess } from '../../../../factory/preflight'
import { addRepo, removeBlocker } from '../../../../factory/repos'

export const dynamic = 'force-dynamic'

/**
 * Repos the operator can file issues for: disabled ones are left out. With
 * `?all`, every registered repo, for the board's filter. With `?manage`,
 * every registered repo and what would block removing it, for settings.
 */
export const GET = (request: NextRequest) => {
  const store = getStore()
  const repos = store.listRepos()
  const { searchParams } = request.nextUrl
  if (searchParams.has('manage')) {
    return Response.json(
      repos.map(({ repo, state, disabledReason }): ManagedRepo => ({
        repo,
        state,
        disabledReason,
        removeBlocker: removeBlocker(store, repo),
      })),
    )
  }
  if (searchParams.has('all')) {
    return Response.json(
      repos.map(({ repo, state }): RepoOption => ({ repo, state })),
    )
  }
  return Response.json(
    repos.flatMap(({ repo, state }): SelectableRepo[] =>
      state === 'disabled' ? [] : [{ repo, state }],
    ),
  )
}

const NewRepoBody = z.object({
  repo: z.string().trim().min(1, 'Name the repo as owner/name.'),
})

/** Registers a repo your gh login can write to. The daemon picks it up on its next poll. */
export const POST = async (request: Request) => {
  const body = await parseBody(request, NewRepoBody, 'Invalid repo.')
  if (body instanceof Response) return body
  try {
    const added = await addRepo(
      { store: getStore(), checkWriteAccess },
      body.repo,
    )
    return Response.json(added, { status: 201 })
  } catch (error) {
    return fail(400, messageOf(error))
  }
}
