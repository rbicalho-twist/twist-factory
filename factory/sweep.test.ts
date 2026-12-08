import { describe, expect, it } from 'vitest'

import type { Gh, LabelChange, Target } from './gh'
import { staleNotice, sweepStale } from './sweep'

describe('staleNotice', () => {
  it('tells a PR to re-add agent:review', () => {
    expect(staleNotice('pr', [])).toContain('Re-add `agent:review` to retry.')
  })

  it('tells an issue to re-add the label that started it', () => {
    expect(staleNotice('issue', [])).toContain(
      'Re-add the label that started it, `agent:explore` or `agent:implement`, to retry.',
    )
  })

  it('tells a spec ticket how to go back in the queue', () => {
    expect(staleNotice('issue', ['spec:4', 'agent:in-progress'])).toContain(
      'Take `agent:blocked` off to put it back in the queue.',
    )
  })

  it('tells a spec to close what its decompose wrote before it retries', () => {
    expect(staleNotice('issue', ['agent:implement-spec'])).toContain(
      'Close any tickets it wrote, then take `agent:blocked` off to retry.',
    )
  })

  it('is a status line, so no later agent reads it as part of the ticket', () => {
    expect(staleNotice('issue', [])).toContain('<!-- factory:status -->')
  })
})

type Call =
  | { kind: 'labels'; target: Target; change: LabelChange }
  | { kind: 'comment'; target: Target; body: string }

const fakeGh = (inProgress: { issue: number[]; pr: number[] }) => {
  const calls: Call[] = []
  const listed: string[][] = []
  const gh: Gh = {
    repo: 'acme/web',
    text: () => Promise.reject(new Error('not used')),
    json: <T>(args: readonly string[]) => {
      listed.push([...args])
      const kind = args[0] as 'issue' | 'pr'
      return Promise.resolve(
        inProgress[kind].map((number) => ({
          number,
          labels: [{ name: 'agent:in-progress' }],
        })) as T,
      )
    },
    labels: (target, change) => {
      calls.push({ kind: 'labels', target, change })
      return Promise.resolve()
    },
    comment: (target, body) => {
      calls.push({ kind: 'comment', target, body })
      return Promise.resolve()
    },
  }
  return { gh, calls, listed }
}

describe('sweepStale', () => {
  it('parks nothing when nothing is in progress', async () => {
    const { gh, calls } = fakeGh({ issue: [], pr: [] })
    expect(await sweepStale(gh)).toBe(0)
    expect(calls).toEqual([])
  })

  it('lists open issues and PRs labelled agent:in-progress', async () => {
    const { gh, listed } = fakeGh({ issue: [], pr: [] })
    await sweepStale(gh)
    expect(listed.map((args) => args[0])).toEqual(['issue', 'pr'])
    for (const args of listed) {
      expect(args).toEqual(
        expect.arrayContaining([
          '--state',
          'open',
          '--label',
          'agent:in-progress',
        ]),
      )
    }
  })

  it('swaps agent:in-progress for agent:blocked on every item and says why', async () => {
    const { gh, calls } = fakeGh({ issue: [3], pr: [7] })
    expect(await sweepStale(gh)).toBe(2)
    expect(calls).toEqual([
      {
        kind: 'labels',
        target: { kind: 'issue', number: 3 },
        change: { remove: ['agent:in-progress'], add: ['agent:blocked'] },
      },
      {
        kind: 'comment',
        target: { kind: 'issue', number: 3 },
        body: staleNotice('issue', ['agent:in-progress']),
      },
      {
        kind: 'labels',
        target: { kind: 'pr', number: 7 },
        change: { remove: ['agent:in-progress'], add: ['agent:blocked'] },
      },
      {
        kind: 'comment',
        target: { kind: 'pr', number: 7 },
        body: staleNotice('pr', ['agent:in-progress']),
      },
    ])
  })
})
