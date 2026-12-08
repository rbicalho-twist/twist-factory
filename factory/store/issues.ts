import type { BoardColumn, IssueRecord, IssueStatus } from './types'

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

/**
 * Why the daemon would not build local issue `id` in `repo`, or null when it
 * would: it must exist, belong to the repo and be `ready`.
 */
export const implementProblem = (
  repo: string,
  id: number,
  issue: IssueRecord | undefined,
): string | null => {
  const name = formatIssueId(id)
  if (!issue) return `${name} does not exist.`
  if (issue.repo.toLowerCase() !== repo.toLowerCase()) {
    return `${name} is in ${issue.repo}, not ${repo}.`
  }
  if (issue.status === 'in-progress') return `${name} is already in progress.`
  if (issue.status !== 'ready') {
    return `${name} is \`${issue.status}\`, not \`ready\`. Set it to \`ready\` on the dashboard to build it.`
  }
  return null
}
