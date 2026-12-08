import { LABEL } from './labels'
import type { RepoRecord } from './store/types'

// Which job the daemon runs next, from one look at the labels across every
// registered repo. Finished work first: a review drains before a new build
// starts, whichever repo either is in. Within a priority level the repos take
// turns, from a cursor the daemon keeps, so one busy repo cannot starve the
// others.

export type Item = {
  readonly number: number
  readonly labels: readonly string[]
}

/** One repo's open items carrying each trigger label. */
export type RepoItems = {
  readonly review: readonly Item[]
  readonly implement: readonly Item[]
}

/** Every repo's items, keyed by `owner/name` in any case. */
export type Snapshot = ReadonlyMap<string, RepoItems>

export type JobKind = keyof RepoItems

export type Job = {
  readonly kind: JobKind
  /** The repo as registered. */
  readonly repo: string
  /** The PR (review) or issue (implement). */
  readonly number: number
}

/** The order jobs run in: earlier kinds first. */
export const PRIORITY: readonly JobKind[] = ['review', 'implement']

export type Busy = { readonly repo: string; readonly number: number }

export type Selection = {
  readonly repos: readonly RepoRecord[]
  readonly snapshot: Snapshot
  /** The repo that got the last job. Its turn comes last next time. */
  readonly cursor?: string
  /** Items this daemon is running right now; their labels may not show it yet. */
  readonly busy?: readonly Busy[]
}

export type Picked = {
  readonly job: Job | null
  readonly cursor: string | undefined
}

const key = (repo: string): string => repo.toLowerCase()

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

const oldest = (
  items: readonly Item[],
  isBusy: (number: number) => boolean,
): number | undefined =>
  items
    .filter((item) => !item.labels.includes(LABEL.inProgress))
    .map(({ number }) => number)
    .filter((number) => !isBusy(number))
    .sort((a, b) => a - b)[0]

export const pickJob = (selection: Selection): Picked => {
  const byKey = new Map(
    [...selection.snapshot].map(([repo, items]) => [key(repo), items]),
  )
  const busy = new Set(
    (selection.busy ?? []).map(({ repo, number }) => `${key(repo)}#${number}`),
  )
  const order = turnOrder(selection.repos, selection.cursor)
  for (const kind of PRIORITY) {
    for (const repo of order) {
      const items = byKey.get(key(repo))?.[kind] ?? []
      const number = oldest(items, (n) => busy.has(`${key(repo)}#${n}`))
      if (number !== undefined) {
        return { job: { kind, repo, number }, cursor: repo }
      }
    }
  }
  return { job: null, cursor: selection.cursor }
}
