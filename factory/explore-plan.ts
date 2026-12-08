// The explore run's plan is checked before anything is written. The agent
// that wrote it has just read a pile of untrusted issues, so a plan that
// breaks any rule is refused whole: nothing is posted, and the batch is
// marked `agent:blocked`.

export type PlanEntry = {
  readonly number: number
  readonly tag: string
  readonly duplicate_of?: number | null
  readonly comment?: string | null
}

export type Plan = { readonly issues: readonly PlanEntry[] }

export const KNOWN_TAGS = ['easy-call', 'needs-a-human', 'blocked'] as const

const sameNumbers = (a: readonly number[], b: readonly number[]): boolean => {
  const left = [...a].sort((x, y) => x - y)
  const right = [...b].sort((x, y) => x - y)
  return left.length === right.length && left.every((n, i) => n === right[i])
}

const isDuplicate = (entry: PlanEntry): boolean => entry.duplicate_of != null

/** Every rule the plan breaks. An empty list means apply it. */
export const planProblems = (
  plan: Plan | null | undefined,
  batch: readonly number[],
): string[] => {
  if (!plan || !Array.isArray(plan.issues)) {
    return ['The explore run returned no plan.']
  }
  const entries = plan.issues
  const problems: string[] = []
  if (
    !sameNumbers(
      entries.map(({ number }) => number),
      batch,
    )
  ) {
    problems.push(
      `The plan needs exactly one entry for each of [${[...batch].sort((a, b) => a - b).join(',')}].`,
    )
  }
  for (const entry of entries) {
    if (!(KNOWN_TAGS as readonly string[]).includes(entry.tag)) {
      problems.push(
        `#${entry.number} has a tag the factory does not know: ${entry.tag}.`,
      )
    }
    if (!/\S/u.test(entry.comment ?? '')) {
      problems.push(`#${entry.number} has an empty comment.`)
    }
    const survivor = entries.find(
      (other) => other.number === entry.duplicate_of && !isDuplicate(other),
    )
    if (isDuplicate(entry) && !survivor) {
      problems.push(
        `#${entry.number} is a duplicate of #${entry.duplicate_of}, which is not a surviving issue in this batch.`,
      )
    }
  }
  return problems
}

/** Survivors first, so "closed as duplicate of #N" points at an issue that already has its findings. */
export const applyOrder = (plan: Plan): PlanEntry[] => {
  const rank = (entry: PlanEntry) => (isDuplicate(entry) ? 1 : 0)
  return [...plan.issues].sort(
    (a, b) => rank(a) - rank(b) || a.number - b.number,
  )
}

export type NextStep =
  | { readonly kind: 'duplicate'; readonly of: number }
  | { readonly kind: 'implement' }
  | { readonly kind: 'human' }

export const nextStep = (entry: PlanEntry): NextStep => {
  if (entry.duplicate_of != null) {
    return { kind: 'duplicate', of: entry.duplicate_of }
  }
  return entry.tag === 'easy-call' ? { kind: 'implement' } : { kind: 'human' }
}

export const nextStepText = (entry: PlanEntry): string => {
  const step = nextStep(entry)
  if (step.kind === 'duplicate') return `Closed as duplicate of #${step.of}.`
  if (step.kind === 'implement') {
    return 'Easy call. Handed to the implementer. Nobody is being asked first.'
  }
  return `Stopped at \`${entry.tag}\`. Settle the open questions, then label \`agent:implement\` yourself.`
}
