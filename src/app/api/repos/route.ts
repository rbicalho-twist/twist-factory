import type { NextRequest } from 'next/server'

import type { RepoOption, SelectableRepo } from '@/server/api'
import { getStore } from '@/server/store'

export const dynamic = 'force-dynamic'

/**
 * Repos the operator can file issues for: disabled ones are left out. With
 * `?all`, every registered repo, for the board's filter.
 */
export const GET = (request: NextRequest) => {
  const repos = getStore().listRepos()
  if (request.nextUrl.searchParams.has('all')) {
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
