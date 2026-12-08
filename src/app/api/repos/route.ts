import type { SelectableRepo } from '@/server/api'
import { getStore } from '@/server/store'

export const dynamic = 'force-dynamic'

/** Repos the operator can file issues for. Disabled ones are left out. */
export const GET = () =>
  Response.json(
    getStore()
      .listRepos()
      .flatMap(({ repo, state }): SelectableRepo[] =>
        state === 'disabled' ? [] : [{ repo, state }],
      ),
  )
