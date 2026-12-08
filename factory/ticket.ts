import { formatIssueId } from './store/issues'
import type { ActivityRecord, IssueRecord } from './store/types'

// What the agent is allowed to read of an issue. A comment reaches it only
// when its author has write access to the repo, and is not one of the
// factory's own status lines, which carry a hidden marker. The factory posts
// as you, so its findings comments pass: they are what the implementer most
// needs to see.

export const STATUS_MARKER = '<!-- factory:status -->'

const TRUSTED = new Set(['OWNER', 'MEMBER', 'COLLABORATOR'])

export type IssueComment = {
  readonly author?: { readonly login?: string } | null
  readonly authorAssociation?: string
  readonly body: string
  readonly createdAt?: string
}

export type Issue = {
  readonly number?: number
  readonly title: string
  readonly body: string
  readonly comments?: readonly IssueComment[]
}

export const trustedComments = (
  comments: readonly IssueComment[],
): IssueComment[] =>
  comments.filter(
    (comment) =>
      TRUSTED.has(comment.authorAssociation ?? '') &&
      !comment.body.includes(STATUS_MARKER),
  )

export const withTrustedComments = <T extends Issue>(issue: T): T => ({
  ...issue,
  comments: trustedComments(issue.comments ?? []),
})

export const renderTicket = (issue: Issue): string => {
  const comments = trustedComments(issue.comments ?? [])
  const head = `# ${issue.title}\n\n${issue.body}`
  if (comments.length === 0) return head
  const rendered = comments
    .map(
      (comment) =>
        `\n### ${comment.author?.login ?? 'unknown'} (${comment.createdAt ?? ''})\n\n${comment.body}\n`,
    )
    .join('')
  return `${head}\n\n## Comments\n${rendered}`
}

/** The issue a pull request closes, from the first `Closes #n` in its body. */
export const closedIssue = (prBody: string): number | null => {
  const match = prBody.match(/\b(?:closes|fixes|resolves) #([0-9]+)/iu)
  return match ? Number.parseInt(match[1], 10) : null
}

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
 * The lines that end a factory PR's body: the ticket it builds, and what the
 * ticket asked, folded away so a reviewer on GitHub can read it without the
 * dashboard.
 */
export const ticketFooter = (issue: LocalTicket): string[] => {
  const id = formatIssueId(issue.id)
  return [
    `Factory ticket ${id}.`,
    '',
    `<details><summary>${id}: ${escapeHtml(issue.title)}</summary>`,
    '',
    issue.description,
    '',
    '</details>',
  ]
}
