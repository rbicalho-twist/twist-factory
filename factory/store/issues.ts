import type {
  BoardColumn,
  IssueRecord,
  IssueStatus,
  JobRecord,
  RunJobPayload,
} from './types'

// Facts about issues that need no database: statuses, board columns and
// `LOC-` ids. Pure, so the dashboard's client code can import them.

/** The board's columns, left to right. */
export const BOARD_COLUMNS = [
  'queue',
  'in-progress',
  'in-review',
  'needs-attention',
  'done',
] as const satisfies readonly BoardColumn[]

export const COLUMN_TITLES: { readonly [C in BoardColumn]: string } = {
  queue: 'Queue',
  'in-progress': 'In progress',
  'in-review': 'In review',
  'needs-attention': 'Needs attention',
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
  'in-review': 'in-review',
  blocked: 'needs-attention',
  'needs-human': 'needs-attention',
  done: 'done',
  wontfix: 'done',
  duplicate: 'done',
}

/** Statuses that only mean "waiting for a job", which the Queue column already says. */
const WAITING_STATUSES: ReadonlySet<IssueStatus> = new Set(['ready', 'queued'])

/**
 * True when a status badge on the card would only repeat its column: the
 * status is the column's name, or one that only waits in the Queue column for a job.
 */
export const statusBadgeIsRedundant = (status: IssueStatus): boolean =>
  STATUS_COLUMN[status] === status || WAITING_STATUSES.has(status)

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
