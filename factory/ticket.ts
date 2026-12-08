import { formatIssueId } from './store/issues'
import type { ActivityRecord, IssueRecord } from './store/types'

// The factory's PR comments carry a hidden marker, so an agent reading the
// PR's conversation can tell the factory's status lines from what people
// wrote.

export const STATUS_MARKER = '<!-- factory:status -->'

type LocalTicket = Pick<IssueRecord, 'id' | 'title' | 'description'>

/**
 * A local issue as its agent reads it: the title, the description, and what
 * explore found. The factory's status and error entries are bookkeeping, and
 * stay out.
 */
export const renderLocalTicket = (
  issue: LocalTicket,
  activity: readonly ActivityRecord[],
): string => {
  const head = `# ${issue.title}\n\n${issue.description}`
  const findings = activity.filter(({ kind }) => kind === 'finding')
  if (findings.length === 0) return head
  const rendered = findings
    .map(({ at, body }) => `\n### ${at}\n\n${body}\n`)
    .join('')
  return `${head}\n\n## Findings\n${rendered}`
}

const escapeHtml = (text: string): string =>
  text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')

/**
 * The lines that end a factory PR's body: the ticket it builds (and the spec
 * it is part of, for a spec child), and what the ticket asked, folded away so
 * a reviewer on GitHub can read it without the dashboard.
 */
export const ticketFooter = (
  issue: LocalTicket,
  options: { readonly spec?: number } = {},
): string[] => {
  const id = formatIssueId(issue.id)
  const partOf =
    options.spec === undefined
      ? ''
      : `, part of spec ${formatIssueId(options.spec)}`
  return [
    `Factory ticket ${id}${partOf}.`,
    '',
    `<details><summary>${id}: ${escapeHtml(issue.title)}</summary>`,
    '',
    issue.description,
    '',
    '</details>',
  ]
}
