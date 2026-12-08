import type { BoardColumn, IssueStatus } from './types'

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
