import type { Gh } from './gh'
import { LABEL } from './labels'
import { itemKey } from './select'
import { exploreRetryHint, retryHint, specRetryHint } from './store/issues'
import type { Store } from './store/store'
import type { IssueRecord, JobRecord } from './store/types'
import { STATUS_MARKER } from './ticket'

// At startup, anything still in progress belongs to a job that died with the
// last daemon: only one daemon runs, and it has not started a job yet. Each
// one is parked as blocked, never retried on its own: a job that took the
// daemon down could take it down again, forever. On GitHub that is anything
// labelled `agent:in-progress`, swept once per repo; in the store, any issue
// left `in-progress`.

export type ItemKind = 'issue' | 'pr'

export const staleNotice = (
  kind: ItemKind,
  labels: readonly string[],
): string => {
  const lost =
    'The factory stopped while it was working on this, so that run was lost. Labelled `agent:blocked`.'
  let retry = 'Re-add `agent:explore` to retry.'
  if (kind === 'pr') retry = 'Re-add `agent:review` to retry.'
  else if (labels.some((label) => label.startsWith('spec:'))) {
    retry = 'Take `agent:blocked` off to put it back in the queue.'
  } else if (labels.includes(LABEL.implementSpec)) {
    retry =
      'Close any tickets it wrote, then take `agent:blocked` off to retry.'
  }
  return `${lost} ${retry} ${STATUS_MARKER}`
}

type Listed = { number: number; labels: { name: string }[] }

/** Parks the repo's in-progress items as blocked, with a comment each. Returns how many. */
export const sweepStale = async (gh: Gh): Promise<number> => {
  let swept = 0
  for (const kind of ['issue', 'pr'] as const) {
    const items = await gh.json<Listed[]>([
      kind,
      'list',
      '--state',
      'open',
      '--label',
      LABEL.inProgress,
      '--limit',
      '1000',
      '--json',
      'number,labels',
    ])
    for (const item of items) {
      const target = { kind, number: item.number }
      await gh.labels(target, {
        remove: [LABEL.inProgress],
        add: [LABEL.blocked],
      })
      await gh.comment(
        target,
        staleNotice(
          kind,
          item.labels.map(({ name }) => name),
        ),
      )
      swept += 1
    }
  }
  return swept
}

/**
 * Moves every issue left `in-progress` to `blocked`, with an `error` entry
 * naming the job that held it, from the jobs the dead daemon left running.
 * Returns the issues it moved.
 */
export const sweepStaleIssues = (
  store: Store,
  abandoned: readonly JobRecord[],
): IssueRecord[] => {
  // A review holds a PR; every other kind holds local issues.
  const holders = new Map(
    abandoned
      .filter(({ kind }) => kind !== 'review')
      .flatMap((job) => job.items.map((item) => [itemKey(item), job])),
  )
  return store.listIssuesInStatus('in-progress').filter((issue) => {
    if (!store.setIssueStatus(issue.id, 'in-progress', 'blocked')) return false
    const job = holders.get(itemKey({ issue: issue.id }))
    const run = job === undefined ? 'it was' : `job \`${job.id}\` was`
    let retry = retryHint(issue)
    if (job?.kind === 'explore') retry = exploreRetryHint
    // A spec job holds its spec only while it decomposes it.
    else if (job?.kind === 'spec' && issue.parentId === null) {
      retry = specRetryHint
    }
    store.appendActivity({
      issueId: issue.id,
      jobId: job?.id ?? null,
      kind: 'error',
      body: `The factory stopped while ${run} working on this, so that run was lost. ${retry}`,
    })
    return true
  })
}
