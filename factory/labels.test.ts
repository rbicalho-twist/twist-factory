import { describe, expect, it } from 'vitest'

import type { Gh } from './gh'
import { ensureLabels } from './labels'

const fakeGh = (existing: readonly string[]) => {
  const calls: string[][] = []
  const gh: Gh = {
    repo: 'acme/web',
    text: (args) => {
      calls.push([...args])
      return Promise.resolve('')
    },
    json: <T>(args: readonly string[]) => {
      calls.push([...args])
      return Promise.resolve(existing.map((name) => ({ name })) as T)
    },
    labels: () => Promise.reject(new Error('not used')),
    comment: () => Promise.reject(new Error('not used')),
  }
  return { gh, calls }
}

const created = (calls: readonly string[][]) =>
  calls
    .filter((args) => args[0] === 'label' && args[1] === 'create')
    .map((args) => args[2])

describe('ensureLabels', () => {
  it('creates only the PR labels', async () => {
    const { gh, calls } = fakeGh([])
    expect(await ensureLabels(gh)).toEqual([
      'agent:review',
      'agent:in-progress',
      'agent:blocked',
    ])
    expect(created(calls)).toEqual([
      'agent:review',
      'agent:in-progress',
      'agent:blocked',
    ])
  })

  it('leaves the labels the repo has alone, issue labels included', async () => {
    const { gh, calls } = fakeGh(['agent:review', 'agent:explore'])
    expect(await ensureLabels(gh)).toEqual([
      'agent:in-progress',
      'agent:blocked',
    ])
    expect(created(calls)).toEqual(['agent:in-progress', 'agent:blocked'])
  })
})
