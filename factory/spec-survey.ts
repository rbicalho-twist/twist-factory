import type { IssueRecord, IssueStatus } from './store/types'

// A spec's program counter. The decompose run files the spec's children in
// the store, each with a `position` and the positions it `dependsOn`. The
// frontier is the lowest-position `queued` child whose dependencies all have
// a PR open (`in-review`, `human-review`) or merged (`done`). Pure: the spec job reads the
// children from the store and hands them in.

export type SpecChild = Pick<IssueRecord, 'id' | 'status' | 'dependsOn'> & {
  readonly position: number | null
}

export type Survey =
  /** No children yet. */
  | { readonly mode: 'decompose' }
  /** Build `ticket`, the frontier. */
  | {
      readonly mode: 'implement'
      readonly ticket: number
      readonly queued: number
      readonly parked: number
    }
  /** Nothing buildable this tick: children in progress, in review, parked, or waiting on those. */
  | {
      readonly mode: 'waiting'
      readonly queued: number
      readonly parked: number
    }
  /** Every child is `done`: so is the spec. */
  | { readonly mode: 'drained' }

/** A dependency at one of these no longer holds its dependants back. */
const MET: readonly IssueStatus[] = ['in-review', 'human-review', 'done']

/** Left for the operator. The queue goes on past them. */
const PARKED: readonly IssueStatus[] = ['blocked', 'needs-human', 'hold']

/** A child with no position sorts last. */
const positionOf = (child: SpecChild): number =>
  child.position ?? Number.MAX_SAFE_INTEGER

export const surveyQueue = (children: readonly SpecChild[]): Survey => {
  if (children.length === 0) return { mode: 'decompose' }
  if (children.every(({ status }) => status === 'done')) {
    return { mode: 'drained' }
  }
  const met = new Set(
    children
      .filter(({ status }) => MET.includes(status))
      .map(({ position }) => position),
  )
  const waiting = children
    .filter(({ status }) => status === 'queued')
    .sort((a, b) => positionOf(a) - positionOf(b))
  const parked = children.filter(({ status }) => PARKED.includes(status)).length
  const frontier = waiting.find(({ dependsOn }) =>
    dependsOn.every((position) => met.has(position)),
  )
  if (!frontier) return { mode: 'waiting', queued: waiting.length, parked }
  return {
    mode: 'implement',
    ticket: frontier.id,
    queued: waiting.length,
    parked,
  }
}

/**
 * Why a decompose run's queue would never drain, or none. Positions are the
 * build order, so a ticket may only depend on positions before its own.
 */
export const queueProblems = (
  tickets: readonly {
    readonly position: number
    readonly dependsOn: readonly number[]
  }[],
): string[] => {
  const problems: string[] = []
  const positions = new Set<number>()
  for (const { position } of tickets) {
    if (positions.has(position)) {
      problems.push(`Position ${position} is used more than once.`)
    }
    positions.add(position)
  }
  for (const { position, dependsOn } of tickets) {
    for (const dependency of dependsOn) {
      if (!positions.has(dependency)) {
        problems.push(
          `Position ${position} depends on position ${dependency}, which is not in the queue.`,
        )
      } else if (dependency >= position) {
        problems.push(
          `Position ${position} depends on position ${dependency}, which does not come before it.`,
        )
      }
    }
  }
  return problems
}
