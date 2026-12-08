import type { Gh } from './gh'
import { LABEL } from './labels'
import { STATUS_MARKER } from './ticket'

// At startup, anything still `agent:in-progress` belongs to a job that died
// with the last daemon: only one daemon runs, and it has not started a job
// yet. Each one is parked with `agent:blocked`, never retried on its own: a
// job that took the daemon down could take it down again, forever. The sweep
// runs once per active repo.

export type ItemKind = 'issue' | 'pr'

export const staleNotice = (kind: ItemKind): string => {
  const lost =
    'The factory stopped while it was working on this, so that run was lost. Labelled `agent:blocked`.'
  const retry =
    kind === 'pr'
      ? 'Re-add `agent:review` to retry.'
      : 'Re-add `agent:implement` to retry.'
  return `${lost} ${retry} ${STATUS_MARKER}`
}

type Listed = { number: number }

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
      'number',
    ])
    for (const item of items) {
      const target = { kind, number: item.number }
      await gh.labels(target, {
        remove: [LABEL.inProgress],
        add: [LABEL.blocked],
      })
      await gh.comment(target, staleNotice(kind))
      swept += 1
    }
  }
  return swept
}
