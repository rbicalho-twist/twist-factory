import { LABEL } from './labels'
import {
  batchNumbers,
  isBatchJob,
  itemNumber,
  type Item,
  type Job,
  type RepoItems,
  type SingleJob,
  type Snapshot,
} from './select'
import { implementProblem, type IssueReader } from './store/issues'
import type { IssueRecord } from './store/types'

// One look at the trigger labels across every active repo. It costs one
// `gh search` per label, however many repos are registered. GitHub's search
// index can fail, and it lags behind label changes, so there is a slower
// path that lists each repo on its own: the daemon takes it when the search
// fails, or when the item it picked turns out not to carry its label any
// more.
//
// Implement work is not on GitHub: it is the store's `ready` issues, which
// the daemon adds to the snapshot with `addReadyIssues`.

/** `gh`, as `ghText` runs it. Injected for tests. */
export type GhRun = (
  args: readonly string[],
  options?: { readonly repo?: string },
) => Promise<string>

/** The jobs GitHub's labels ask for. */
type GithubKind = Exclude<keyof RepoItems, 'implement'>

type ImplementJob = Extract<SingleJob, { kind: 'implement' }>

/** A job whose items carry a trigger label on GitHub. */
export type GithubJob = Exclude<Job, ImplementJob>

type Source = {
  readonly kind: GithubKind
  readonly label: string
  /** `gh search prs` or `gh pr list`. */
  readonly search: 'prs' | 'issues'
  readonly list: 'pr' | 'issue'
}

const SOURCES: readonly Source[] = [
  { kind: 'review', label: LABEL.review, search: 'prs', list: 'pr' },
  { kind: 'explore', label: LABEL.explore, search: 'issues', list: 'issue' },
  {
    kind: 'spec',
    label: LABEL.implementSpec,
    search: 'issues',
    list: 'issue',
  },
]

const LIMIT = '1000'

type Found = {
  number: number
  labels: { name: string }[]
  repository?: { nameWithOwner: string }
}

const toItem = ({ number, labels }: Found): Item => ({
  number,
  labels: labels.map(({ name }) => name),
})

const emptyItems = (): Record<keyof RepoItems, Item[]> => ({
  review: [],
  implement: [],
  explore: [],
  spec: [],
})

const bySearch = async (
  gh: GhRun,
  repos: readonly string[],
): Promise<Snapshot> => {
  const snapshot = new Map(
    repos.map((repo) => [repo.toLowerCase(), emptyItems()]),
  )
  for (const source of SOURCES) {
    const found = JSON.parse(
      await gh([
        'search',
        source.search,
        '--state',
        'open',
        '--label',
        source.label,
        ...repos.flatMap((repo) => ['--repo', repo]),
        '--limit',
        LIMIT,
        '--json',
        'number,labels,repository',
      ]),
    ) as Found[]
    for (const result of found) {
      const repo = result.repository?.nameWithOwner.toLowerCase() ?? ''
      snapshot.get(repo)?.[source.kind].push(toItem(result))
    }
  }
  return snapshot
}

const byListing = async (
  gh: GhRun,
  repos: readonly string[],
): Promise<Snapshot> => {
  const snapshot = new Map<string, RepoItems>()
  for (const repo of repos) {
    const items = emptyItems()
    for (const source of SOURCES) {
      items[source.kind] = await listOpen(gh, source, repo)
    }
    snapshot.set(repo.toLowerCase(), items)
  }
  return snapshot
}

export type Taken = {
  readonly snapshot: Snapshot
  readonly source: 'search' | 'list'
  /** Why the search was not used, when it failed. */
  readonly searchError?: unknown
}

/** The open items carrying each trigger label in the given repos. */
export const takeSnapshot = async (
  gh: GhRun,
  repos: readonly string[],
  options: { readonly search?: boolean } = {},
): Promise<Taken> => {
  if (repos.length === 0) return { snapshot: new Map(), source: 'search' }
  if (options.search !== false) {
    try {
      return { snapshot: await bySearch(gh, repos), source: 'search' }
    } catch (searchError) {
      return {
        snapshot: await byListing(gh, repos),
        source: 'list',
        searchError,
      }
    }
  }
  return { snapshot: await byListing(gh, repos), source: 'list' }
}

const SOURCE_OF = Object.fromEntries(
  SOURCES.map((source) => [source.kind, source]),
) as Record<GithubKind, Source>

const listOpen = async (
  gh: GhRun,
  source: Source,
  repo: string,
): Promise<Item[]> =>
  (
    JSON.parse(
      await gh(
        [
          source.list,
          'list',
          '--state',
          'open',
          '--label',
          source.label,
          '--limit',
          LIMIT,
          '--json',
          'number,labels',
        ],
        { repo },
      ),
    ) as Found[]
  ).map(toItem)

/**
 * Whether the items a job was picked for still want it: open, with its
 * trigger label, and not taken by another job (nor, for a spec, parked). A
 * search result can be minutes old; this asks GitHub directly. A batch job
 * lists its label in its repo and is wanted while every item it was picked
 * for is still in that list.
 */
export const isStillWanted = async (
  gh: GhRun,
  job: GithubJob,
): Promise<boolean> => {
  const source = SOURCE_OF[job.kind]
  if (isBatchJob(job)) {
    const wanting = new Set(
      batchNumbers(job.kind, await listOpen(gh, source, job.repo)),
    )
    return job.items.every(({ issue }) => wanting.has(issue))
  }
  const viewed = JSON.parse(
    await gh(
      [
        source.list,
        'view',
        String(itemNumber(job.item)),
        '--json',
        'state,labels',
      ],
      {
        repo: job.repo,
      },
    ),
  ) as { state: string; labels: { name: string }[] }
  const labels = viewed.labels.map(({ name }) => name)
  return (
    viewed.state === 'OPEN' &&
    labels.includes(source.label) &&
    !labels.includes(LABEL.inProgress)
  )
}

/**
 * The snapshot with each `ready` issue from the store in its repo's implement
 * queue. Issues in repos the snapshot does not cover (paused, disabled) are
 * left out.
 */
export const addReadyIssues = (
  snapshot: Snapshot,
  issues: readonly IssueRecord[],
): Snapshot => {
  const merged = new Map(
    [...snapshot].map(([repo, items]) => [
      repo,
      { ...items, implement: [...items.implement] },
    ]),
  )
  for (const issue of issues) {
    merged
      .get(issue.repo.toLowerCase())
      ?.implement.push({ number: issue.id, labels: [] })
  }
  return merged
}

/**
 * Whether an implement job's issue still wants building: `ready`, in the
 * job's repo. Read from the store, which is always current.
 */
export const isIssueStillReady = (
  getIssue: IssueReader,
  job: ImplementJob,
): boolean =>
  implementProblem(job.repo, job.item.issue, getIssue(job.item.issue)) === null
