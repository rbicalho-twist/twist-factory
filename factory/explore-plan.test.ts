import { describe, expect, it } from 'vitest'

import {
  applyOrder,
  nextStep,
  nextStepText,
  planProblems,
  type Plan,
} from './explore-plan'

const plan: Plan = {
  issues: [
    { id: 7, tag: 'needs-a-human', findings: 'Same as LOC-3', duplicate_of: 3 },
    { id: 3, tag: 'needs-a-human', findings: 'Findings' },
    { id: 5, tag: 'easy-call', findings: 'Findings' },
  ],
}

describe('planProblems', () => {
  it('accepts a plan with one good entry per issue in the batch', () => {
    expect(planProblems(plan, [3, 5, 7], [])).toEqual([])
  })

  it('refuses a missing plan', () => {
    expect(planProblems(null, [3], [])).toEqual([
      'The explore run returned no plan.',
    ])
  })

  it('refuses a plan that misses an issue or adds one', () => {
    expect(planProblems(plan, [3, 5, 7, 9], [])).toEqual([
      'The plan needs exactly one entry for each of LOC-3, LOC-5, LOC-7, LOC-9.',
    ])
    expect(planProblems(plan, [3, 5], [])).toHaveLength(1)
  })

  it('refuses a tag the factory does not branch on', () => {
    const bad = { issues: [{ id: 1, tag: 'ship-it', findings: 'x' }] }
    expect(planProblems(bad, [1], [])).toEqual([
      'LOC-1 has a tag the factory does not know: ship-it.',
    ])
  })

  it('refuses empty findings', () => {
    const bad = { issues: [{ id: 1, tag: 'blocked', findings: '  \n' }] }
    expect(planProblems(bad, [1], [])).toEqual(['LOC-1 has empty findings.'])
  })

  it('accepts a duplicate of another open issue in the repo, outside the batch', () => {
    const outside = {
      issues: [{ id: 2, tag: 'blocked', findings: 'x', duplicate_of: 1 }],
    }
    expect(planProblems(outside, [2], [1, 4])).toEqual([])
  })

  it('refuses a duplicate of an issue that is neither open in the repo nor surviving in the batch', () => {
    const unknown = {
      issues: [{ id: 2, tag: 'blocked', findings: 'x', duplicate_of: 1 }],
    }
    expect(planProblems(unknown, [2], [4])).toEqual([
      'LOC-2 is a duplicate of LOC-1, which is not a surviving issue in this batch or another open issue in the repo.',
    ])
    const chained = {
      issues: [
        { id: 1, tag: 'blocked', findings: 'x', duplicate_of: 2 },
        { id: 2, tag: 'blocked', findings: 'x', duplicate_of: 1 },
      ],
    }
    expect(planProblems(chained, [1, 2], [])).toHaveLength(2)
    const itself = {
      issues: [{ id: 1, tag: 'blocked', findings: 'x', duplicate_of: 1 }],
    }
    expect(planProblems(itself, [1], [])).toHaveLength(1)
  })
})

describe('applyOrder', () => {
  it('puts survivors first, then duplicates, each by id', () => {
    expect(applyOrder(plan).map(({ id }) => id)).toEqual([3, 5, 7])
  })
})

describe('nextStep', () => {
  it('marks a duplicate whatever its tag, sends an easy call to ready, and anything else to needs-human', () => {
    expect(nextStep(plan.issues[0])).toEqual({ status: 'duplicate', of: 3 })
    expect(nextStep(plan.issues[2])).toEqual({ status: 'ready' })
    expect(nextStep(plan.issues[1])).toEqual({ status: 'needs-human' })
    expect(nextStep({ id: 1, tag: 'blocked', findings: 'x' })).toEqual({
      status: 'needs-human',
    })
  })

  it('says what happens next in words', () => {
    expect(nextStepText(plan.issues[0])).toBe('Duplicate of LOC-3.')
    expect(nextStepText(plan.issues[2])).toContain('`ready`')
    expect(nextStepText(plan.issues[1])).toContain('Stopped at `needs-a-human`')
  })
})
