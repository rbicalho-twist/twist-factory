import { LABEL } from './labels'
import type { IssueRef, ItemRef, PrRef, RepoRecord } from './store/types'

// Which job the daemon runs next, from one look at the labels across every
// registered repo. Finished work first: a review drains before a new build
// starts, whichever repo either is in, and a spec moves on only when nothing
// else is waiting. Within a priority level the repos take turns, from a
// cursor the daemon keeps, so one busy repo cannot starve the others. A job
// queued as a command (the dashboard's "run now") goes ahead of all of them.

export type Item = {
  readonly number: number
  readonly labels: readonly string[]
}

/** One repo's open items carrying each trigger label. */
export type RepoItems = {
  readonly review: readonly Item[]
  readonly implement: readonly Item[]
  readonly explore: readonly Item[]
  readonly spec: readonly Item[]
}

/** Every repo's items, keyed by `owner/name` in any case. */
export type Snapshot = ReadonlyMap<string, RepoItems>

export type JobKind = keyof RepoItems

/** A job about one PR (review) or one issue (implement). */
export type SingleJob =
  | {
      readonly kind: 'review'
      /** The repo as registered. */
      readonly repo: string
      readonly item: PrRef
    }
  | {
      readonly kind: 'implement'
      /** The repo as registered. */
      readonly repo: string
      readonly item: IssueRef
    }

/**
 * A job about a repo's whole set of items: every issue in the explore batch,
 * or every spec that may have a step to take. The job lists the explore
 * batch again itself; a spec job surveys each spec's queue in this order
 * and moves the first one with work on by one step.
 */
export type BatchJob = {
  readonly [K in 'explore' | 'spec']: {
    readonly kind: K
    /** The repo as registered. */
    readonly repo: string
    readonly items: readonly IssueRef[]
  }
}['explore' | 'spec']

export type Job = SingleJob | BatchJob

export const isBatchJob = (job: Job): job is BatchJob =>
  job.kind === 'explore' || job.kind === 'spec'

/** The order jobs run in: earlier kinds first. */
export const PRIORITY: readonly JobKind[] = [
  'review',
  'implement',
  'explore',
  'spec',
]

/** A `run-job` command from the store, as the job it asks for. */
export type QueuedJob = {
  readonly commandId: number
  readonly job: Job
}

export type Selection = {
  readonly repos: readonly RepoRecord[]
  readonly snapshot: Snapshot
  /** The repo that got the last job. Its turn comes last next time. */
  readonly cursor?: string
  /** Jobs this daemon is running right now; their labels may not show it yet. */
  readonly busy?: readonly Job[]
  /**
   * Jobs that found nothing to do since the daemon last idled, such as a
   * spec whose queue is drained. Not picked again until then, or the daemon
   * would survey them in a tight loop.
   */
  readonly idle?: readonly Job[]
  /** Jobs queued as commands, oldest first. They run before any label. */
  readonly queued?: readonly QueuedJob[]
}

export type Picked = {
  readonly job: Job | null
  readonly cursor: string | undefined
  /** Set when the job came from a queued command. */
  readonly commandId?: number
}

const key = (repo: string): string => repo.toLowerCase()

/** The item's issue or PR number. */
export const itemNumber = (item: ItemRef): number =>
  'pr' in item ? item.pr : item.issue

/** Names an item so that issue 17 and PR 17 differ: `issue:17`, `pr:17`. */
export const itemKey = (item: ItemRef): string =>
  'pr' in item ? `pr:${item.pr}` : `issue:${item.issue}`

/** Issue numbers as the items a batch job works. */
export const issueRefs = (issues: readonly number[]): IssueRef[] =>
  issues.map((issue) => ({ issue }))

/** The items a job works, oldest first. */
export const jobItems = (job: Job): readonly ItemRef[] =>
  isBatchJob(job) ? job.items : [job.item]

/** Names a job by its repo, kind and items, whatever the repo's case. */
export const jobKey = (job: Job): string =>
  `${key(job.repo)}#${job.kind}#${jobItems(job).map(itemKey).join(',')}`

/** Names one item in one repo, for the busy check. */
const repoItemKey = (repo: string, item: ItemRef): string =>
  `${key(repo)}#${itemKey(item)}`

/** The active repos in turn order: the ones after the cursor, then the rest. */
const turnOrder = (repos: readonly RepoRecord[], cursor?: string): string[] => {
  const names = repos
    .filter(({ state }) => state === 'active')
    .map(({ repo }) => repo)
    .sort((a, b) => key(a).localeCompare(key(b)))
  if (cursor === undefined) return names
  const after = names.findIndex((name) => key(name) > key(cursor))
  if (after === -1) return names
  return [...names.slice(after), ...names.slice(0, after)]
}

const has = (item: Item, label: string): boolean => item.labels.includes(label)

const free = (items: readonly Item[], ...unless: string[]): number[] =>
  items
    .filter((item) => !has(item, LABEL.inProgress))
    .filter((item) => !unless.some((label) => has(item, label)))
    .map(({ number }) => number)
    .sort((a, b) => a - b)

/**
 * The items a batch job of `kind` would take, oldest first. A spec whose
 * decompose failed is parked with `agent:blocked`, or every tick would
 * decompose it again.
 */
export const batchNumbers = (
  kind: BatchJob['kind'],
  items: readonly Item[],
): number[] => (kind === 'spec' ? free(items, LABEL.blocked) : free(items))

/** The job of `kind` this repo's items ask for, if any, before checking what is busy. */
const candidate = (
  kind: JobKind,
  repo: string,
  items: RepoItems,
  isBusy: (item: ItemRef) => boolean,
): Job | undefined => {
  if (kind === 'review') {
    const pr = free(items.review).find((n) => !isBusy({ pr: n }))
    return pr === undefined ? undefined : { kind, repo, item: { pr } }
  }
  if (kind === 'implement') {
    const issue = free(items.implement).find((n) => !isBusy({ issue: n }))
    return issue === undefined ? undefined : { kind, repo, item: { issue } }
  }
  const numbers = batchNumbers(kind, items[kind])
  return numbers.length === 0
    ? undefined
    : { kind, repo, items: issueRefs(numbers) }
}

export const pickJob = (selection: Selection): Picked => {
  const byKey = new Map(
    [...selection.snapshot].map(([repo, items]) => [key(repo), items]),
  )
  const busy = selection.busy ?? []
  const busyItems = new Set(
    busy.flatMap((job) =>
      jobItems(job).map((item) => repoItemKey(job.repo, item)),
    ),
  )
  // One explore and one spec job per repo at a time: two would take the
  // same batch, or build the same frontier ticket.
  const busyBatches = new Set(
    busy.filter(isBatchJob).map((job) => `${key(job.repo)}#${job.kind}`),
  )
  const clashes = (job: Job): boolean =>
    isBatchJob(job)
      ? busyBatches.has(`${key(job.repo)}#${job.kind}`)
      : busyItems.has(repoItemKey(job.repo, job.item))
  // A command runs whatever the labels say, and even if the same job just
  // found nothing to do: someone asked for it. It waits while it would clash.
  const command = (selection.queued ?? []).find(({ job }) => !clashes(job))
  if (command) {
    return {
      job: command.job,
      cursor: selection.cursor,
      commandId: command.commandId,
    }
  }
  const idle = new Set((selection.idle ?? []).map(jobKey))
  const order = turnOrder(selection.repos, selection.cursor)
  for (const kind of PRIORITY) {
    for (const repo of order) {
      const items = byKey.get(key(repo))
      if (!items || busyBatches.has(`${key(repo)}#${kind}`)) continue
      const job = candidate(kind, repo, items, (item) =>
        busyItems.has(repoItemKey(repo, item)),
      )
      if (job && !idle.has(jobKey(job))) return { job, cursor: repo }
    }
  }
  return { job: null, cursor: selection.cursor }
}
