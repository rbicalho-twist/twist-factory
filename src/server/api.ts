// Shapes the dashboard's route handlers send. Client code imports these
// types only.

import type {
  ActivityRecord,
  BoardColumn,
  IssueRecord,
  JobRecord,
  RepoState,
} from '../../factory/store/types'

/** A repo the operator can file an issue for: active or paused. */
export type SelectableRepo = {
  readonly repo: string
  readonly state: Exclude<RepoState, 'disabled'>
}

/** A registered repo the board can be filtered by, whatever its state. */
export type RepoOption = {
  readonly repo: string
  readonly state: RepoState
}

/** A registered repo as the settings page shows it. */
export type ManagedRepo = {
  readonly repo: string
  readonly state: RepoState
  readonly disabledReason: string | null
  /** Why Remove is refused right now, or null when it would go through. */
  readonly removeBlocker: string | null
}

/** A card on the board: the issue and the newest job that worked it. */
export type BoardCard = {
  readonly issue: IssueRecord
  readonly latestJob: JobRecord | null
  /** The job an agent is working the issue or its PR in right now. */
  readonly runningJob: JobRecord | null
}

export type BoardView = { readonly [C in BoardColumn]: readonly BoardCard[] }

/** Everything the side sheet shows about one issue. */
export type IssueDetail = {
  readonly issue: IssueRecord
  /** Oldest first. */
  readonly activity: readonly ActivityRecord[]
  /** Newest first. */
  readonly jobs: readonly JobRecord[]
}

export type ApiError = { readonly error: string }
