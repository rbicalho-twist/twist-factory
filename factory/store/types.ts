// The records the factory keeps in its SQLite store. The daemon writes them;
// the dashboard imports these types to read them. Timestamps are ISO 8601
// strings in UTC.

export type RepoState = 'active' | 'paused' | 'disabled'

/** Per-repo replacements for the stack defaults. Each one is optional and wins over its default on its own. */
export type RepoOverrides = {
  readonly install?: string
  readonly test?: string
  readonly build?: string
  /** May contain `{{PORT}}`, replaced with the job's port. */
  readonly devServer?: string
  /** A shell command, run in the worktree after install, that fails when the pre-commit hook is not installed. */
  readonly hookCheck?: string
}

export type RepoRecord = {
  /** `owner/name`, as GitHub spells it. */
  readonly repo: string
  readonly state: RepoState
  /** Why the factory disabled the repo. Null unless `state` is `disabled`. */
  readonly disabledReason: string | null
  readonly overrides: RepoOverrides
  /** Appended to every agent prompt for this repo. */
  readonly extraInstructions: string | null
  /** The Claude model for this repo's agents. Null means the factory default. */
  readonly model: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export type JobKind = 'review' | 'implement' | 'explore' | 'spec'

export type IssueRef = { readonly issue: number }
export type PrRef = { readonly pr: number }

/** One item a job works: an issue or a PR, never told apart by number alone. */
export type ItemRef = IssueRef | PrRef

export type JobStatus =
  'queued' | 'running' | 'succeeded' | 'failed' | 'blocked' | 'nothing-to-do'

export type JobRecord = {
  /** Also the name of the job's run dir. */
  readonly id: string
  readonly repo: string
  readonly kind: JobKind
  /** The issues or PRs the job works. */
  readonly items: readonly ItemRef[]
  readonly status: JobStatus
  readonly startedAt: string | null
  readonly finishedAt: string | null
  readonly runDir: string | null
  readonly outcome: string | null
}

export type EventLevel = 'info' | 'warn' | 'error'

export type EventRecord = {
  readonly id: number
  /** Null for the daemon's own events: ticks, sweeps, start and stop. */
  readonly jobId: string | null
  readonly at: string
  readonly level: EventLevel
  readonly message: string
}

export type CommandKind = 'run-job'

export type CommandRecord = {
  readonly id: number
  readonly kind: CommandKind
  readonly repo: string
  readonly payload: unknown
  readonly createdAt: string
  readonly consumedAt: string | null
  readonly result: string | null
}

/**
 * What a `run-job` command asks for: the same jobs as `factory run`. A spec
 * job with no issue moves the repo's first spec with work on by one step.
 */
export type RunJobPayload =
  | { readonly kind: 'review'; readonly pr: number }
  | { readonly kind: 'implement'; readonly issue: number }
  | { readonly kind: 'explore' }
  | { readonly kind: 'spec'; readonly issue?: number }

/**
 * Where an issue stands. Every change is a compare-and-set, by the daemon or
 * the dashboard.
 *
 * - `hold`: parked by the operator.
 * - `explore`: waiting for the explore batch.
 * - `ready`: waiting for implement.
 * - `spec`: a spec with work left.
 * - `queued`: a spec child waiting on the frontier.
 * - `in-progress`: a job holds it.
 * - `in-review`: its PR is open, waiting for or under the agent's review.
 * - `human-review`: the agent reviewed its PR and marked it ready; a person
 *   reviews and merges it.
 * - `blocked`: a job, or the review of its PR, failed or was interrupted.
 * - `needs-human`: explore or the factory stopped here, or a spec child's
 *   PR was closed without merging.
 * - `done`: PR merged, or spec drained.
 * - `wontfix`, `duplicate`: closed without being built, by the operator,
 *   explore, or a PR closed without merging.
 */
export type IssueStatus =
  | 'hold'
  | 'explore'
  | 'ready'
  | 'spec'
  | 'queued'
  | 'in-progress'
  | 'in-review'
  | 'human-review'
  | 'blocked'
  | 'needs-human'
  | 'done'
  | 'wontfix'
  | 'duplicate'

export type IssueRecord = {
  /** Global across repos. Shown as `LOC-<id>`. */
  readonly id: number
  readonly repo: string
  readonly title: string
  readonly description: string
  readonly status: IssueStatus
  /** The spec, for spec children. */
  readonly parentId: number | null
  /** The child's place in its spec's queue. Null unless a spec child. */
  readonly position: number | null
  /** Positions of the spec's children this one waits on. */
  readonly dependsOn: readonly number[]
  readonly duplicateOf: number | null
  readonly prNumber: number | null
  readonly createdAt: string
  readonly updatedAt: string
  /** When the status last changed. The board's Done window counts from it. */
  readonly statusChangedAt: string
}

/**
 * - `finding`: explore output, which goes to implementers.
 * - `status`: progress notes.
 * - `error`: a failed job, with the job id, reason and log tail.
 */
export type ActivityKind = 'finding' | 'status' | 'error'

/** What the factory did on an issue. Only the daemon writes these. */
export type ActivityRecord = {
  readonly id: number
  readonly issueId: number
  /** The job that wrote it, if any. */
  readonly jobId: string | null
  readonly kind: ActivityKind
  readonly body: string
  readonly at: string
}

export type BoardColumn =
  'queue' | 'in-progress' | 'agent-review' | 'needs-human' | 'done'

/** The board's columns in order, each with its issues. */
export type Board = { readonly [C in BoardColumn]: readonly IssueRecord[] }
