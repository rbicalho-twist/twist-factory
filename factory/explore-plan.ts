import { formatIssueId } from './store/issues'

// The explore run's plan is checked before anything is written. The agent
// that wrote it has just read a pile of issues, so a plan that breaks any
// rule is refused whole: nothing is recorded, and the batch is `blocked`.
// Ids are local issue ids, `LOC-<id>`.

export type PlanEntry = {
  readonly id: number
  readonly tag: string
  readonly duplicate_of?: number | null
  readonly findings?: string | null
}

export type Plan = { readonly issues: readonly PlanEntry[] }

export const KNOWN_TAGS = ['easy-call', 'needs-a-human', 'blocked'] as const

const sorted = (ids: readonly number[]): number[] =>
  [...ids].sort((a, b) => a - b)

const sameIds = (a: readonly number[], b: readonly number[]): boolean => {
  const left = sorted(a)
  const right = sorted(b)
  return left.length === right.length && left.every((n, i) => n === right[i])
}

const isDuplicate = (entry: PlanEntry): boolean => entry.duplicate_of != null

/**
 * Every rule the plan breaks. An empty list means apply it. `batch` is the
 * issues explored; `others` the repo's other open issues, which a batch
 * issue may duplicate.
 */
export const planProblems = (
  plan: Plan | null | undefined,
  batch: readonly number[],
  others: readonly number[],
): string[] => {
  if (!plan || !Array.isArray(plan.issues)) {
    return ['The explore run returned no plan.']
  }
  const entries = plan.issues
  const problems: string[] = []
  if (
    !sameIds(
      entries.map(({ id }) => id),
      batch,
    )
  ) {
    problems.push(
      `The plan needs exactly one entry for each of ${sorted(batch).map(formatIssueId).join(', ')}.`,
    )
  }
  const open = new Set(others.filter((id) => !batch.includes(id)))
  for (const entry of entries) {
    const name = formatIssueId(entry.id)
    if (!(KNOWN_TAGS as readonly string[]).includes(entry.tag)) {
      problems.push(
        `${name} has a tag the factory does not know: ${entry.tag}.`,
      )
    }
    if (!/\S/u.test(entry.findings ?? '')) {
      problems.push(`${name} has empty findings.`)
    }
    if (!isDuplicate(entry)) continue
    const of = Number(entry.duplicate_of)
    const survivor = entries.some(
      (other) =>
        other.id === of && other.id !== entry.id && !isDuplicate(other),
    )
    if (!survivor && !open.has(of)) {
      problems.push(
        `${name} is a duplicate of ${formatIssueId(of)}, which is not a surviving issue in this batch or another open issue in the repo.`,
      )
    }
  }
  return problems
}

/** Survivors first, so a duplicate points at an issue that already has its findings. */
export const applyOrder = (plan: Plan): PlanEntry[] => {
  const rank = (entry: PlanEntry) => (isDuplicate(entry) ? 1 : 0)
  return [...plan.issues].sort((a, b) => rank(a) - rank(b) || a.id - b.id)
}

/** The status an explored issue moves to. */
export type NextStep =
  | { readonly status: 'duplicate'; readonly of: number }
  | { readonly status: 'ready' }
  | { readonly status: 'needs-human' }

export const nextStep = (entry: PlanEntry): NextStep => {
  if (entry.duplicate_of != null) {
    return { status: 'duplicate', of: entry.duplicate_of }
  }
  return entry.tag === 'easy-call'
    ? { status: 'ready' }
    : { status: 'needs-human' }
}

export const nextStepText = (entry: PlanEntry): string => {
  const step = nextStep(entry)
  if (step.status === 'duplicate') {
    return `Duplicate of ${formatIssueId(step.of)}.`
  }
  if (step.status === 'ready') {
    return 'Easy call. Moved to `ready` for the implementer. Nobody is being asked first.'
  }
  return `Stopped at \`${entry.tag}\`. Settle the open questions, then set it to \`ready\` on the dashboard.`
}
