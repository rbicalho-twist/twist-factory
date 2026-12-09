import { describe, expect, it } from 'vitest'

import { queueProblems, surveyQueue, type SpecChild } from './spec-survey'
import type { IssueStatus } from './store/types'

const child = (
  id: number,
  position: number,
  options: { dependsOn?: number[]; status?: IssueStatus } = {},
): SpecChild => ({
  id,
  position,
  dependsOn: options.dependsOn ?? [],
  status: options.status ?? 'queued',
})

describe('surveyQueue', () => {
  it('decomposes a spec that has no children yet', () => {
    expect(surveyQueue([])).toEqual({ mode: 'decompose' })
  })

  it('takes the lowest queued position whose dependencies are in review or done', () => {
    const children = [
      child(13, 3, { dependsOn: [1, 2] }),
      child(11, 1, { status: 'done' }),
      child(12, 2, { status: 'in-review' }),
      child(14, 4, { dependsOn: [3] }),
    ]
    expect(surveyQueue(children)).toEqual({
      mode: 'implement',
      ticket: 13,
      queued: 2,
      parked: 0,
    })
  })

  it('counts a dependency waiting on a human review as met', () => {
    expect(
      surveyQueue([
        child(11, 1, { status: 'human-review' }),
        child(12, 2, { dependsOn: [1] }),
      ]),
    ).toMatchObject({ mode: 'implement', ticket: 12 })
  })

  it('skips a child whose dependency is still queued or being built', () => {
    expect(
      surveyQueue([
        child(12, 2, { dependsOn: [1] }),
        child(11, 1, { status: 'in-progress' }),
        child(14, 3),
      ]),
    ).toMatchObject({ mode: 'implement', ticket: 14 })
    expect(
      surveyQueue([child(12, 2, { dependsOn: [1] }), child(11, 1)]),
    ).toMatchObject({ mode: 'implement', ticket: 11 })
  })

  it('does not count a parked dependency as met', () => {
    expect(
      surveyQueue([
        child(11, 1, { status: 'blocked' }),
        child(12, 2, { dependsOn: [1] }),
      ]),
    ).toEqual({ mode: 'waiting', queued: 1, parked: 1 })
  })

  it('skips parked children, so a failure is not rebuilt every tick', () => {
    expect(
      surveyQueue([
        child(11, 1, { status: 'blocked' }),
        child(12, 2, { status: 'needs-human' }),
        child(13, 3, { status: 'hold' }),
        child(14, 4),
      ]),
    ).toEqual({ mode: 'implement', ticket: 14, queued: 1, parked: 3 })
  })

  it('has nothing to do while every child is at least in review but not all done', () => {
    expect(
      surveyQueue([
        child(11, 1, { status: 'done' }),
        child(12, 2, { status: 'in-review' }),
      ]),
    ).toEqual({ mode: 'waiting', queued: 0, parked: 0 })
  })

  it('is drained once every child is done', () => {
    expect(
      surveyQueue([
        child(11, 1, { status: 'done' }),
        child(12, 2, { status: 'done' }),
      ]),
    ).toEqual({ mode: 'drained' })
  })
})

describe('queueProblems', () => {
  const ticket = (position: number, dependsOn: number[] = []) => ({
    position,
    dependsOn,
  })

  it('accepts distinct positions that depend on earlier ones', () => {
    expect(
      queueProblems([ticket(1), ticket(2, [1]), ticket(3, [1, 2])]),
    ).toEqual([])
  })

  it('refuses a repeated position, a missing dependency and a cycle', () => {
    expect(queueProblems([ticket(1), ticket(1)])).toEqual([
      'Position 1 is used more than once.',
    ])
    expect(queueProblems([ticket(1, [4])])).toEqual([
      'Position 1 depends on position 4, which is not in the queue.',
    ])
    expect(queueProblems([ticket(1, [2]), ticket(2, [1])])).toEqual([
      'Position 1 depends on position 2, which does not come before it.',
    ])
  })
})
