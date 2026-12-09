import type {
  BoardColumn,
  IssueRecord,
  IssueStatus,
  JobKind,
  JobRecord,
  RunJobPayload,
} from './types'

// Facts about issues that need no database: statuses, board columns and
// `LOC-` ids. Pure, so the dashboard's client code can import them.

/** The board's columns, left to right. */
export const BOARD_COLUMNS = [
  'queue',
  'in-progress',
  'agent-review',
  'needs-human',
  'done',
] as const satisfies readonly BoardColumn[]

export const COLUMN_TITLES: { readonly [C in BoardColumn]: string } = {
  queue: 'Queue',
  'in-progress': 'In progress',
  'agent-review': 'Agent review',
  'needs-human': 'Needs human',
  done: 'Done',
}

/** Every status has a column, so the compiler catches a status left out. */
export const STATUS_COLUMN: { readonly [S in IssueStatus]: BoardColumn } = {
  hold: 'queue',
  explore: 'queue',
  ready: 'queue',
  spec: 'queue',
  queued: 'queue',
  'in-progress': 'in-progress',
  'in-review': 'agent-review',
  'human-review': 'needs-human',
  blocked: 'needs-human',
  'needs-human': 'needs-human',
  done: 'done',
  wontfix: 'done',
  duplicate: 'done',
}

/**
 * Statuses whose badge would only repeat the column: the column's own status,
 * or one that only waits in the Queue column for a job.
 */
const COLUMN_STATUSES: ReadonlySet<IssueStatus> = new Set([
  'ready',
  'queued',
  'in-progress',
  'in-review',
  'done',
])

/**
 * True when the card needs no status badge: it would only repeat the column,
 * or the column says what to do with a badge of its own (`humanBadge`).
 */
export const statusBadgeIsRedundant = (status: IssueStatus): boolean =>
  COLUMN_STATUSES.has(status) || STATUS_COLUMN[status] === 'needs-human'

/** The PR's state decides these, so only the PR poll moves an issue into them. */
export const PR_STATUSES: ReadonlySet<IssueStatus> = new Set([
  'in-review',
  'human-review',
])

/** Needs human reads failures first, then decisions, then PRs to review. */
const NEEDS_HUMAN_RANK: Partial<Record<IssueStatus, number>> = {
  blocked: 0,
  'needs-human': 1,
  'human-review': 2,
}

/**
 * Orders two Needs human issues by kind. Ties keep their order, since sort
 * is stable: the board's, oldest first.
 */
export const compareNeedsHuman = (a: IssueRecord, b: IssueRecord): number =>
  (NEEDS_HUMAN_RANK[a.status] ?? 0) - (NEEDS_HUMAN_RANK[b.status] ?? 0)

const JOB_NAMES: { readonly [K in JobKind]: string } = {
  review: 'Review',
  implement: 'Implement',
  explore: 'Explore',
  spec: 'Spec',
}

/**
 * What a Needs human card asks of you, or null for a card in another column.
 * A `blocked` issue names the job that failed: its latest job when that
 * failed, or else the review of its PR, which runs as a PR job.
 */
export const humanBadge = (
  issue: Pick<IssueRecord, 'status' | 'prNumber'>,
  latestJob: Pick<JobRecord, 'kind' | 'status'> | null,
): string | null => {
  switch (issue.status) {
    case 'human-review':
      return 'Review PR'
    case 'needs-human':
      return 'Needs decision'
    case 'blocked':
      if (
        latestJob &&
        (latestJob.status === 'failed' || latestJob.status === 'blocked')
      ) {
        return `${JOB_NAMES[latestJob.kind]} failed`
      }
      return issue.prNumber === null ? 'Failed' : 'Review failed'
    default:
      return null
  }
}

/**
 * The job an agent is working the issue in: one whose items hold the issue,
 * or its PR in the same repo (repos match case-insensitively). `running` is newest first, so the newest wins.
 */
export const runningJobOf = (
  issue: IssueRecord,
  running: readonly JobRecord[],
): JobRecord | null =>
  running.find(({ repo, items }) =>
    items.some((item) =>
      'pr' in item
        ? item.pr === issue.prNumber &&
          repo.toLowerCase() === issue.repo.toLowerCase()
        : item.issue === issue.id,
    ),
  ) ?? null

/** Every status, in the order the board's columns read. */
export const ISSUE_STATUSES = Object.keys(STATUS_COLUMN) as IssueStatus[]

export const formatIssueId = (id: number): string => `LOC-${id}`

/** `LOC-42` or `42`, in any case. Undefined for anything else. */
export const parseIssueId = (text: string): number | undefined => {
  const match = /^(?:LOC-)?([1-9]\d*)$/iu.exec(text.trim())
  return match ? Number(match[1]) : undefined
}

/** The status an issue waits in before a job takes it: `queued` for a spec child, `ready` for the rest. */
export const queueStatus = (
  issue: Pick<IssueRecord, 'parentId'>,
): IssueStatus => (issue.parentId === null ? 'ready' : 'queued')

/** How the operator retries an issue a job left `blocked`. */
export const retryHint = (issue: Pick<IssueRecord, 'parentId'>): string =>
  `Set it back to \`${queueStatus(issue)}\` on the dashboard to retry.`

/** How the operator builds again an issue whose PR closed unmerged. */
export const rebuildHint =
  'Set it back to `ready` on the dashboard to build it again.'

/** How the operator retries an issue an explore batch left `blocked`. */
export const exploreRetryHint =
  'Set it back to `explore` on the dashboard to retry.'

/** Reads an issue from the store. */
export type IssueReader = (id: number) => IssueRecord | undefined

/** How the operator retries a spec whose decompose left it `blocked`. */
export const specRetryHint = 'Set it back to `spec` on the dashboard to retry.'

/**
 * Why a job would not take local issue `id` in `repo` from `status`, or null
 * when it would: it must exist, belong to the repo and be in `status`.
 * `purpose` ends the hint for an issue in some other status.
 */
const waitingProblem = (
  repo: string,
  id: number,
  issue: IssueRecord | undefined,
  status: IssueStatus,
  purpose: string,
): string | null => {
  const name = formatIssueId(id)
  if (!issue) return `${name} does not exist.`
  if (issue.repo.toLowerCase() !== repo.toLowerCase()) {
    return `${name} is in ${issue.repo}, not ${repo}.`
  }
  if (issue.status === 'in-progress') return `${name} is already in progress.`
  if (issue.status !== status) {
    return `${name} is \`${issue.status}\`, not \`${status}\`. Set it to \`${status}\` on the dashboard to ${purpose}.`
  }
  return null
}

/** Why the daemon would not build local issue `id` in `repo`, or null when it would: it must be `ready`. */
export const implementProblem = (
  repo: string,
  id: number,
  issue: IssueRecord | undefined,
): string | null => waitingProblem(repo, id, issue, 'ready', 'build it')

/** Why the daemon would not move spec `id` in `repo` on, or null when it would: it must be `spec`. */
export const specProblem = (
  repo: string,
  id: number,
  issue: IssueRecord | undefined,
): string | null => waitingProblem(repo, id, issue, 'spec', 'work it as a spec')

/**
 * The `run-job` payload that works the issue now, or why there is none: a
 * `ready` issue is implemented, a spec or a queued spec child moves its spec
 * on, and an `explore` issue runs its repo's explore batch.
 */
export const runNowPayload = (issue: IssueRecord): RunJobPayload | string => {
  switch (issue.status) {
    case 'ready':
      return { kind: 'implement', issue: issue.id }
    case 'spec':
      return { kind: 'spec', issue: issue.id }
    case 'queued':
      return issue.parentId === null
        ? `${formatIssueId(issue.id)} is \`queued\` but belongs to no spec.`
        : { kind: 'spec', issue: issue.parentId }
    case 'explore':
      return { kind: 'explore' }
    case 'in-progress':
      return `${formatIssueId(issue.id)} is already in progress.`
    default:
      return `${formatIssueId(issue.id)} is \`${issue.status}\`. Set it to \`ready\`, \`explore\` or \`spec\` to run a job on it.`
  }
}
