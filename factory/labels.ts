import type { Gh } from './gh'

// The labels are the factory's state machine. A trigger label comes off when
// a job takes the item, `agent:in-progress` goes on, and the job ends by
// putting on the next label: `agent:review`, `agent:implement`,
// `needs-a-human`, or `agent:blocked`.

export const LABEL = {
  explore: 'agent:explore',
  implement: 'agent:implement',
  review: 'agent:review',
  implementSpec: 'agent:implement-spec',
  inProgress: 'agent:in-progress',
  blocked: 'agent:blocked',
  queued: 'agent:queued',
  needsAHuman: 'needs-a-human',
} as const

export const specLabel = (spec: number): string => `spec:${spec}`

type LabelSpec = {
  readonly name: string
  readonly color: string
  readonly description: string
}

const LABELS: readonly LabelSpec[] = [
  {
    name: LABEL.explore,
    color: '5319E7',
    description: 'Ask the factory to explore this issue',
  },
  {
    name: LABEL.implement,
    color: '5319E7',
    description: 'Hand this issue to the implementer agent',
  },
  {
    name: LABEL.review,
    color: '5319E7',
    description: "Ask the factory's reviewer to read this pull request",
  },
  {
    name: LABEL.implementSpec,
    color: '5319E7',
    description: 'Work this spec through the implement-spec queue',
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
  {
    name: LABEL.queued,
    color: 'FEF2C0',
    description: 'Waiting for the implement-spec chain',
  },
  {
    name: LABEL.needsAHuman,
    color: 'D93F0B',
    description: 'The factory stopped here',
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

export const createSpecLabel = (gh: Gh, spec: number): Promise<void> =>
  createLabel(gh, {
    name: specLabel(spec),
    color: 'BFD4F2',
    description: `A ticket in the queue for spec #${spec}`,
  })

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
