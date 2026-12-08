import type { Gh } from './gh'

// The labels are the PR half of the factory's state machine. Issues live in
// the store, so these are the only labels the factory creates or reads.
// `agent:review` asks for a review; `agent:in-progress` goes on while the
// review job holds the PR; `agent:blocked` goes on when it fails.

export const LABEL = {
  review: 'agent:review',
  inProgress: 'agent:in-progress',
  blocked: 'agent:blocked',
} as const

type LabelSpec = {
  readonly name: string
  readonly color: string
  readonly description: string
}

const LABELS: readonly LabelSpec[] = [
  {
    name: LABEL.review,
    color: '5319E7',
    description: "Ask the factory's reviewer to read this pull request",
  },
  {
    name: LABEL.inProgress,
    color: 'FBCA04',
    description: 'An agent is working on this right now',
  },
  {
    name: LABEL.blocked,
    color: 'B60205',
    description: 'An agent run failed here. Its comment says how to retry',
  },
]

export const createLabel = async (gh: Gh, label: LabelSpec): Promise<void> => {
  await gh.text([
    'label',
    'create',
    label.name,
    '--color',
    label.color,
    '--description',
    label.description,
    '--force',
  ])
}

/** Creates whichever of the factory's labels the repo does not have yet. */
export const ensureLabels = async (gh: Gh): Promise<string[]> => {
  const existing = new Set(
    (
      await gh.json<{ name: string }[]>([
        'label',
        'list',
        '--limit',
        '500',
        '--json',
        'name',
      ])
    ).map(({ name }) => name),
  )
  const missing = LABELS.filter(({ name }) => !existing.has(name))
  for (const label of missing) await createLabel(gh, label)
  return missing.map(({ name }) => name)
}
