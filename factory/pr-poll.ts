import { LABEL } from './labels'
import type { GhRun } from './snapshot'
import { rebuildHint, retryHint } from './store/issues'
import type { Store } from './store/store'
import type { IssueRecord, IssueStatus } from './store/types'

// The PR is the source of truth for every issue whose status it decides:
// `in-review`, `human-review`, and `blocked` once it has a PR. Each tick,
// every repo with such issues gets one `gh pr list --state all`; a repo with
// none costs no call. Each issue moves to where its PR says:
//
// - merged: `done`.
// - closed without merging: `wontfix`. A spec child goes to
//   `needs-human` instead: its dependants wait on someone deciding.
// - open with `agent:review` or `agent:in-progress`: `in-review`, the agent's
//   review is queued or running.
// - open with `agent:blocked`: `blocked`, the review failed.
// - open and a draft: `in-review`.
// - open and ready: `human-review`, a person takes it from here.
//
// A `blocked` issue leaves only when its PR merges or asks for a review
// again: it may have failed a later job, on top of an old PR. Each move is a
// compare-and-set from the status the issue was listed in, so an issue the
// operator moved while `gh` ran stays where they put it. Issues the operator
// moved off the PR track (`hold`, `wontfix`, ...) are never listed.

/** A PR's state, as `gh pr list --json state` spells it. */
type PrState = 'OPEN' | 'CLOSED' | 'MERGED'

type Listed = {
  readonly number: number
  readonly state: PrState
  readonly isDraft: boolean
  readonly labels: readonly { readonly name: string }[]
}

/** The statuses a PR moves its issue to. */
export type PrMoveTo = Extract<
  IssueStatus,
  'done' | 'wontfix' | 'needs-human' | 'in-review' | 'human-review' | 'blocked'
>

/** An issue whose PR decides its status, with that PR. */
type Tracked = { readonly issue: IssueRecord; readonly pr: number }

export type PrMove = Tracked & { readonly to: PrMoveTo }

export type PrPollFailure = {
  readonly repo: string
  readonly error: unknown
}

export type PrPoll = {
  readonly moves: readonly PrMove[]
  /** Repos whose PRs could not be listed. Their issues wait for a later tick. */
  readonly failures: readonly PrPollFailure[]
  /**
   * Issues whose PR the list left out. Search lags a just-opened PR; one
   * left out tick after tick needs a look.
   */
  readonly unlisted: readonly Tracked[]
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * A search that covers every PR opened for these issues: each was opened
 * after its issue was filed. A day early, so no time zone can cut one off.
 */
const createdSince = (tracked: readonly Tracked[]): string => {
  const oldest = Math.min(
    ...tracked.map(({ issue }) => Date.parse(issue.createdAt)),
  )
  return `created:>=${new Date(oldest - DAY_MS).toISOString().slice(0, 10)}`
}

const listPrs = async (
  gh: GhRun,
  repo: string,
  tracked: readonly Tracked[],
): Promise<Map<number, Listed>> => {
  const listed = JSON.parse(
    await gh(
      [
        'pr',
        'list',
        '--state',
        'all',
        '--search',
        createdSince(tracked),
        '--limit',
        '1000',
        '--json',
        'number,state,isDraft,labels',
      ],
      { repo },
    ),
  ) as Listed[]
  return new Map(listed.map((pr) => [pr.number, pr]))
}

/** Where the PR puts its issue, from its status now and whether it is a spec child. Null leaves it. */
const destination = (
  issue: Pick<IssueRecord, 'status' | 'parentId'>,
  pr: Listed,
): PrMoveTo | null => {
  if (pr.state === 'MERGED') return 'done'
  const has = (name: string) => pr.labels.some((label) => label.name === name)
  const reviewAsked = has(LABEL.review) || has(LABEL.inProgress)
  // A `blocked` issue may have failed a later job, on top of an old PR: only
  // a merge or a fresh review request speaks for it.
  if (issue.status === 'blocked') return reviewAsked ? 'in-review' : null
  if (pr.state === 'CLOSED') {
    return issue.parentId === null ? 'wontfix' : 'needs-human'
  }
  if (reviewAsked) return 'in-review'
  if (has(LABEL.blocked)) return 'blocked'
  return pr.isDraft ? 'in-review' : 'human-review'
}

/** The activity a move writes on its issue, if any. */
const activityFor = (
  issue: IssueRecord,
  pr: number,
  to: PrMoveTo,
): string | null => {
  switch (to) {
    case 'wontfix':
      return `PR #${pr} was closed without merging, so this issue is now \`wontfix\`. ${rebuildHint}`
    case 'needs-human':
      return `PR #${pr} was closed without merging. ${retryHint(issue)}`
    case 'blocked':
      return `The review of PR #${pr} failed; its PR comment says why. Put \`${LABEL.review}\` back on the PR to retry.`
    case 'human-review':
      return `The agent reviewed PR #${pr} and marked it ready. It's yours to review and merge.`
    default:
      return null
  }
}

/** Moves the issue where its PR says, if it is still in the status it was listed in. */
const settle = (
  store: Store,
  { issue, pr }: Tracked,
  listed: Listed,
): PrMove | null => {
  const to = destination(issue, listed)
  if (to === null || to === issue.status) return null
  if (!store.setIssueStatus(issue.id, issue.status, to)) return null
  const body = activityFor(issue, pr, to)
  if (body !== null) {
    store.appendActivity({
      issueId: issue.id,
      jobId: null,
      kind: 'status',
      body,
    })
  }
  return { issue, pr, to }
}

const tracked = (store: Store, repo: string): Tracked[] =>
  store
    .listPrTrackIssues(repo)
    .flatMap((issue) =>
      issue.prNumber === null ? [] : [{ issue, pr: issue.prNumber }],
    )

/** Moves each issue on the PR track to where its PR says. Disabled repos are left out. */
export const pollPrs = async (gh: GhRun, store: Store): Promise<PrPoll> => {
  const moves: PrMove[] = []
  const failures: PrPollFailure[] = []
  const unlisted: Tracked[] = []
  for (const { repo, state } of store.listRepos()) {
    if (state === 'disabled') continue
    const entries = tracked(store, repo)
    if (entries.length === 0) continue
    let prs: Map<number, Listed>
    try {
      prs = await listPrs(gh, repo, entries)
    } catch (error) {
      failures.push({ repo, error })
      continue
    }
    for (const entry of entries) {
      const listed = prs.get(entry.pr)
      if (listed === undefined) {
        unlisted.push(entry)
        continue
      }
      const move = settle(store, entry, listed)
      if (move) moves.push(move)
    }
  }
  return { moves, failures, unlisted }
}
