// Shapes the dashboard's route handlers send. Client code imports these
// types only.

import type { RepoState } from '../../factory/store/types'

/** A repo the operator can file an issue for: active or paused. */
export type SelectableRepo = {
  readonly repo: string
  readonly state: Exclude<RepoState, 'disabled'>
}

export type ApiError = { readonly error: string }
