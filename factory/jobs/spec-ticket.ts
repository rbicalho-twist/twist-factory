import type { Store } from '../store/store'
import type { IssueRecord } from '../store/types'
import { renderLocalTicket } from '../ticket'
import type { Deps, JobResult } from './context'
import { buildIssue } from './implement'

// One child from a spec's queue, built like a one-off issue: claimed from
// `queued`, `in-review` once its PR opens, which is what moves the frontier
// on. A child it could not build is left `blocked`, so the queue skips it
// rather than rebuilding it.

export const SPEC_TICKET_TIMEOUT_MINUTES = 60

/** A spec as its agents read it: its title, description and findings. */
export const renderSpec = (store: Store, spec: IssueRecord): string =>
  renderLocalTicket(
    { ...spec, title: `Spec: ${spec.title}` },
    store.listActivity(spec.id),
  )

/** Builds a spec's frontier child to a draft PR. `nothing-to-do` when the child was no longer `queued`. */
export const buildSpecTicket = (
  deps: Deps,
  spec: IssueRecord,
  ticket: number,
): Promise<JobResult> =>
  buildIssue(deps, ticket, {
    kind: 'spec',
    from: 'queued',
    items: [{ issue: spec.id }, { issue: ticket }],
    name: `spec-loc-${spec.id}-loc-${ticket}`,
    branch: `agent/spec-loc-${spec.id}-loc-${ticket}`,
    timeoutMinutes: SPEC_TICKET_TIMEOUT_MINUTES,
    script: 'implement-spec/build.ts',
    fallbackBody: "Built by the factory's implement-spec chain.",
    files: { 'spec.md': renderSpec(deps.store, spec) },
    spec: spec.id,
  })
