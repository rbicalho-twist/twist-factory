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
    { number: 7, tag: 'needs-a-human', comment: 'Same as #3', duplicate_of: 3 },
    { number: 3, tag: 'needs-a-human', comment: 'Findings' },
    { number: 5, tag: 'easy-call', comment: 'Findings' },
  ],
}

describe('planProblems', () => {
  it('accepts a plan with one good entry per issue in the batch', () => {
    expect(planProblems(plan, [3, 5, 7])).toEqual([])
  })

  it('refuses a missing plan', () => {
    expect(planProblems(null, [3])).toEqual([
      'The explore run returned no plan.',
    ])
  })

  it('refuses a plan that misses an issue or adds one', () => {
    expect(planProblems(plan, [3, 5, 7, 9])).toEqual([
      'The plan needs exactly one entry for each of [3,5,7,9].',
    ])
    expect(planProblems(plan, [3, 5])).toHaveLength(1)
  })

  it('refuses a tag the factory does not branch on', () => {
    const bad = { issues: [{ number: 1, tag: 'ship-it', comment: 'x' }] }
    expect(planProblems(bad, [1])).toEqual([
      '#1 has a tag the factory does not know: ship-it.',
    ])
  })

  it('refuses an empty comment', () => {
    const bad = { issues: [{ number: 1, tag: 'blocked', comment: '  \n' }] }
    expect(planProblems(bad, [1])).toEqual(['#1 has an empty comment.'])
  })

  it('refuses a duplicate of an issue outside the batch, or of another duplicate', () => {
    const outside = {
      issues: [{ number: 2, tag: 'blocked', comment: 'x', duplicate_of: 1 }],
    }
    expect(planProblems(outside, [2])).toEqual([
      '#2 is a duplicate of #1, which is not a surviving issue in this batch.',
    ])
    const chained = {
      issues: [
        { number: 1, tag: 'blocked', comment: 'x', duplicate_of: 2 },
        { number: 2, tag: 'blocked', comment: 'x', duplicate_of: 1 },
      ],
    }
    expect(planProblems(chained, [1, 2])).toHaveLength(2)
  })
})

describe('applyOrder', () => {
  it('puts survivors first, then duplicates, each by number', () => {
    expect(applyOrder(plan).map(({ number }) => number)).toEqual([3, 5, 7])
  })
})

describe('nextStep', () => {
  it('closes a duplicate whatever its tag, hands an easy call on, and stops anything else', () => {
    expect(nextStep(plan.issues[0])).toEqual({ kind: 'duplicate', of: 3 })
    expect(nextStep(plan.issues[2])).toEqual({ kind: 'implement' })
    expect(nextStep(plan.issues[1])).toEqual({ kind: 'human' })
    expect(nextStepText(plan.issues[1])).toContain('Stopped at `needs-a-human`')
  })
})
