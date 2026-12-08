import type { GhRun } from './snapshot'
import { retryHint } from './store/issues'
import type { Store } from './store/store'
import type { IssueRecord } from './store/types'

// What happened to the PRs the factory opened. Each tick, every repo with
// issues `in-review` gets one `gh pr list --state all`; a repo with none costs
// no call. A merged PR moves its issue to `done`, one closed without merging
// to `needs-human`, and an open one leaves it alone. Each move is a
// compare-and-set from `in-review`, so an issue the operator moved while `gh`
// ran stays where they put it.

/** A PR's state, as `gh pr list --json state` spells it. */
type PrState = 'OPEN' | 'CLOSED' | 'MERGED'

/** Where a PR's state moves its issue. An open PR moves it nowhere. */
const MOVE_TO = {
  MERGED: 'done',
  CLOSED: 'needs-human',
} as const satisfies Partial<Record<PrState, string>>

/** An issue in review, with the PR it waits on. */
type Reviewed = { readonly issue: IssueRecord; readonly pr: number }

export type MergeMove = Reviewed & {
  readonly to: (typeof MOVE_TO)[keyof typeof MOVE_TO]
}

export type MergePollFailure = {
  readonly repo: string
  readonly error: unknown
}

export type MergePoll = {
  readonly moves: readonly MergeMove[]
  /** Repos whose PRs could not be listed. Their issues wait for a later tick. */
  readonly failures: readonly MergePollFailure[]
  /**
   * Issues whose PR the list left out. Search lags a just-opened PR; one
   * left out tick after tick needs a look.
   */
  readonly unlisted: readonly Reviewed[]
}

type Listed = { readonly number: number; readonly state: PrState }

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * A search that covers every PR opened for these issues: each was opened
 * after its issue was filed. A day early, so no time zone can cut one off.
 */
const createdSince = (reviewed: readonly Reviewed[]): string => {
  const oldest = Math.min(
    ...reviewed.map(({ issue }) => Date.parse(issue.createdAt)),
  )
  return `created:>=${new Date(oldest - DAY_MS).toISOString().slice(0, 10)}`
}

const listStates = async (
  gh: GhRun,
  repo: string,
  reviewed: readonly Reviewed[],
): Promise<Map<number, PrState>> => {
  const listed = JSON.parse(
    await gh(
      [
        'pr',
        'list',
        '--state',
        'all',
        '--search',
        createdSince(reviewed),
        '--limit',
        '1000',
        '--json',
        'number,state',
      ],
      { repo },
    ),
  ) as Listed[]
  return new Map(listed.map(({ number, state }) => [number, state]))
}

/** Moves the issue where its PR's state says, if it is still `in-review`. */
const settle = (
  store: Store,
  { issue, pr }: Reviewed,
  state: PrState,
): MergeMove | null => {
  if (state === 'OPEN') return null
  const to = MOVE_TO[state]
  if (!store.setIssueStatus(issue.id, 'in-review', to)) return null
  if (to === 'needs-human') {
    store.appendActivity({
      issueId: issue.id,
      jobId: null,
      kind: 'status',
      body: `PR #${pr} was closed without merging. ${retryHint(issue)}`,
    })
  }
  return { issue, pr, to }
}

const inReview = (store: Store, repo: string): Reviewed[] =>
  store
    .listInReviewIssues(repo)
    .flatMap((issue) =>
      issue.prNumber === null ? [] : [{ issue, pr: issue.prNumber }],
    )

/** Moves each `in-review` issue whose PR merged or closed. Disabled repos are left out. */
export const pollMerges = async (
  gh: GhRun,
  store: Store,
): Promise<MergePoll> => {
  const moves: MergeMove[] = []
  const failures: MergePollFailure[] = []
  const unlisted: Reviewed[] = []
  for (const { repo, state } of store.listRepos()) {
    if (state === 'disabled') continue
    const reviewed = inReview(store, repo)
    if (reviewed.length === 0) continue
    let states: Map<number, PrState>
    try {
      states = await listStates(gh, repo, reviewed)
    } catch (error) {
      failures.push({ repo, error })
      continue
    }
    for (const entry of reviewed) {
      const prState = states.get(entry.pr)
      if (prState === undefined) {
        unlisted.push(entry)
        continue
      }
      const move = settle(store, entry, prState)
      if (move) moves.push(move)
    }
  }
  return { moves, failures, unlisted }
}
