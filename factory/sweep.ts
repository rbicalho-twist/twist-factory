import type { Gh } from './gh'
import { LABEL } from './labels'
import { STATUS_MARKER } from './ticket'

// At startup, anything still `agent:in-progress` belongs to a job that died
// with the last daemon: only one daemon runs, and it has not started a job
// yet. Each one is parked with `agent:blocked`, never retried on its own: a
// job that took the daemon down could take it down again, forever. The sweep
// runs once per active repo.

export type ItemKind = 'issue' | 'pr'

export const staleNotice = (
  kind: ItemKind,
  labels: readonly string[],
): string => {
  const lost =
    'The factory stopped while it was working on this, so that run was lost. Labelled `agent:blocked`.'
  let retry =
    'Re-add the label that started it, `agent:explore` or `agent:implement`, to retry.'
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
