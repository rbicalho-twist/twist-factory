import type { ReviewComment } from './review-schema'

// Where each finding the review left goes. GitHub takes an inline review
// comment only on a line inside a hunk of the diff, on the new side, and
// rejects a review whole if one comment misses. So the findings on such a
// line are posted inline, and the rest are dropped from the review and
// written out in the verdict instead.

/** The lines GitHub accepts an inline comment on: every new-side line in a hunk, per file. */
export const diffLines = (diff: string): Map<string, Set<number>> => {
  const files = new Map<string, Set<number>>()
  let inHeader = false
  let lines: Set<number> | undefined
  let next = 0

  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      inHeader = true
      lines = undefined
      continue
    }
    if (inHeader) {
      if (line.startsWith('+++ b/')) {
        lines = new Set()
        files.set(line.slice('+++ b/'.length), lines)
      }
      if (!line.startsWith('@@')) continue
      inHeader = false
    }
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u)
    if (hunk) {
      next = Number(hunk[1])
      continue
    }
    if (lines && (line.startsWith('+') || line.startsWith(' '))) {
      lines.add(next)
      next++
    }
  }

  return files
}

export type Placed = {
  /** On a line in the diff: posted as inline comments. */
  readonly posted: ReviewComment[]
  /** Anywhere else: written out in full in the verdict. */
  readonly dropped: ReviewComment[]
}

export const placeFindings = (
  diff: string,
  findings: readonly ReviewComment[],
): Placed => {
  const hunks = diffLines(diff)
  const inDiff = ({ path, line }: ReviewComment) =>
    hunks.get(path)?.has(line) ?? false
  return {
    posted: findings.filter(inDiff),
    dropped: findings.filter((finding) => !inDiff(finding)),
  }
}

/** The body of `POST /repos/{owner}/{repo}/pulls/{n}/reviews` for the posted findings. */
export const reviewRequest = (
  commitId: string,
  posted: readonly ReviewComment[],
) => ({
  commit_id: commitId,
  event: 'COMMENT' as const,
  body: 'The findings this review left for you, on their lines. The verdict is in its own comment.',
  comments: posted.map(({ path, line, body }) => ({
    path,
    line,
    side: 'RIGHT' as const,
    body,
  })),
})
