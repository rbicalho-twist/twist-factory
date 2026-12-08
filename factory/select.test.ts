import { describe, expect, it } from 'vitest'

import { pickJob, type Job, type RepoItems, type Snapshot } from './select'
import type { RepoRecord, RepoState } from './store/types'

const repo = (name: string, state: RepoState = 'active'): RepoRecord => ({
  repo: name,
  state,
  disabledReason: state === 'disabled' ? 'no access' : null,
  overrides: {},
  extraInstructions: null,
  model: null,
  createdAt: '2026-12-08T10:00:00.000Z',
  updatedAt: '2026-12-08T10:00:00.000Z',
})

const item = (number: number, ...labels: string[]) => ({ number, labels })

const items = (partial: Partial<RepoItems>): RepoItems => ({
  review: [],
  implement: [],
  explore: [],
  spec: [],
  ...partial,
})

const snapshot = (byRepo: Record<string, Partial<RepoItems>>): Snapshot =>
  new Map(Object.entries(byRepo).map(([name, found]) => [name, items(found)]))

const repos = [repo('acme/a'), repo('acme/b'), repo('acme/c')]

describe('pickJob', () => {
  it('returns no job when nothing carries a trigger label', () => {
    expect(pickJob({ repos, snapshot: snapshot({}) }).job).toBeNull()
  })

  it('reviews before it implements, whichever repo either is in', () => {
    const { job } = pickJob({
      repos,
      snapshot: snapshot({
        'acme/a': { implement: [item(3)] },
        'acme/c': { review: [item(9)] },
      }),
    })
    expect(job).toEqual({ kind: 'review', repo: 'acme/c', item: { pr: 9 } })
  })

  it('implements when no review is waiting', () => {
    const { job } = pickJob({
      repos,
      snapshot: snapshot({ 'acme/b': { implement: [item(3)] } }),
    })
    expect(job).toEqual({
      kind: 'implement',
      repo: 'acme/b',
      item: { issue: 3 },
    })
  })

  it('takes the oldest item in a repo first', () => {
    const { job } = pickJob({
      repos,
      snapshot: snapshot({
        'acme/a': { implement: [item(12), item(4), item(7)] },
      }),
    })
    expect(job).toMatchObject({ item: { issue: 4 } })
  })

  it('skips an item another job already holds', () => {
    const { job } = pickJob({
      repos,
      snapshot: snapshot({
        'acme/a': { review: [item(4, 'agent:in-progress'), item(8)] },
      }),
    })
    expect(job).toMatchObject({ repo: 'acme/a', item: { pr: 8 } })
  })

  it('skips an item this daemon is already running', () => {
    const { job } = pickJob({
      repos,
      snapshot: snapshot({ 'acme/a': { review: [item(4), item(8)] } }),
      busy: [{ kind: 'review', repo: 'acme/a', item: { pr: 4 } }],
    })
    expect(job).toMatchObject({ repo: 'acme/a', item: { pr: 8 } })
  })

  it('tells an issue and a PR with the same number apart', () => {
    const { job } = pickJob({
      repos,
      snapshot: snapshot({ 'acme/a': { implement: [item(17)] } }),
      busy: [{ kind: 'review', repo: 'acme/a', item: { pr: 17 } }],
    })
    expect(job).toEqual({
      kind: 'implement',
      repo: 'acme/a',
      item: { issue: 17 },
    })
  })

  it('retries a blocked item whose trigger label was put back', () => {
    const { job } = pickJob({
      repos,
      snapshot: snapshot({
        'acme/a': { implement: [item(5, 'agent:blocked')] },
      }),
    })
    expect(job).toMatchObject({ kind: 'implement', item: { issue: 5 } })
  })

  it('skips paused and disabled repos', () => {
    const { job } = pickJob({
      repos: [
        repo('acme/a', 'paused'),
        repo('acme/b', 'disabled'),
        repo('acme/c'),
      ],
      snapshot: snapshot({
        'acme/a': { review: [item(1)] },
        'acme/b': { review: [item(2)] },
        'acme/c': { implement: [item(3)] },
      }),
    })
    expect(job).toEqual({
      kind: 'implement',
      repo: 'acme/c',
      item: { issue: 3 },
    })
  })

  it('ignores items from repos that are not registered', () => {
    const { job } = pickJob({
      repos,
      snapshot: snapshot({ 'other/x': { review: [item(1)] } }),
    })
    expect(job).toBeNull()
  })

  it('matches repo names whatever their case', () => {
    const { job } = pickJob({
      repos: [repo('Acme/Web')],
      snapshot: snapshot({ 'acme/web': { review: [item(1)] } }),
    })
    expect(job).toEqual({ kind: 'review', repo: 'Acme/Web', item: { pr: 1 } })
  })

  describe('round-robin within a priority level', () => {
    const everyRepoReviews = snapshot({
      'acme/a': { review: [item(1), item(2)] },
      'acme/b': { review: [item(1)] },
      'acme/c': { review: [item(1)] },
    })

    it('starts with the first repo and moves the cursor to it', () => {
      const picked = pickJob({ repos, snapshot: everyRepoReviews })
      expect(picked.job).toMatchObject({ repo: 'acme/a' })
      expect(picked.cursor).toBe('acme/a')
    })

    it('gives the next repo after the cursor its turn', () => {
      const picked = pickJob({
        repos,
        snapshot: everyRepoReviews,
        cursor: 'acme/a',
      })
      expect(picked.job).toMatchObject({ repo: 'acme/b' })
      expect(picked.cursor).toBe('acme/b')
    })

    it('wraps around past the last repo', () => {
      const picked = pickJob({
        repos,
        snapshot: everyRepoReviews,
        cursor: 'acme/c',
      })
      expect(picked.job).toMatchObject({ repo: 'acme/a' })
    })

    it('passes over repos with nothing at that level', () => {
      const picked = pickJob({
        repos,
        snapshot: snapshot({
          'acme/a': { review: [item(1)] },
          'acme/c': { review: [item(1)] },
        }),
        cursor: 'acme/a',
      })
      expect(picked.job).toEqual({
        kind: 'review',
        repo: 'acme/c',
        item: { pr: 1 },
      })
    })

    it('keeps priority ahead of the turn order', () => {
      const picked = pickJob({
        repos,
        snapshot: snapshot({
          'acme/a': { review: [item(1)] },
          'acme/b': { implement: [item(1)] },
        }),
        cursor: 'acme/a',
      })
      expect(picked.job).toMatchObject({ kind: 'review' })
    })

    it('carries on from a cursor whose repo has since been removed', () => {
      const picked = pickJob({
        repos,
        snapshot: everyRepoReviews,
        cursor: 'acme/bb',
      })
      expect(picked.job).toMatchObject({ repo: 'acme/c' })
    })

    it('leaves the cursor alone when there is nothing to do', () => {
      const picked = pickJob({
        repos,
        snapshot: snapshot({}),
        cursor: 'acme/b',
      })
      expect(picked).toEqual({ job: null, cursor: 'acme/b' })
    })
  })

  describe('explore and spec', () => {
    it('explores after review and implement, and advances a spec last', () => {
      const all = {
        'acme/a': { spec: [item(1)] },
        'acme/b': { explore: [item(2)] },
        'acme/c': { implement: [item(3)], review: [item(4)] },
      }
      const pick = (byRepo: Record<string, Partial<RepoItems>>) =>
        pickJob({ repos, snapshot: snapshot(byRepo) }).job?.kind
      expect(pick(all)).toBe('review')
      expect(pick({ ...all, 'acme/c': { implement: [item(3)] } })).toBe(
        'implement',
      )
      expect(pick({ ...all, 'acme/c': {} })).toBe('explore')
      expect(pick({ 'acme/a': { spec: [item(1)] } })).toBe('spec')
    })

    it("explores a repo's whole batch in one job, oldest first", () => {
      const { job } = pickJob({
        repos,
        snapshot: snapshot({
          'acme/b': {
            explore: [item(9), item(2), item(5, 'agent:in-progress')],
          },
        }),
      })
      expect(job).toEqual({
        kind: 'explore',
        repo: 'acme/b',
        items: [{ issue: 2 }, { issue: 9 }],
      })
    })

    it("lists a repo's specs oldest first, leaving out blocked and in-progress ones", () => {
      const { job } = pickJob({
        repos,
        snapshot: snapshot({
          'acme/a': {
            spec: [
              item(30),
              item(10, 'agent:blocked'),
              item(20),
              item(15, 'agent:in-progress'),
            ],
          },
        }),
      })
      expect(job).toEqual({
        kind: 'spec',
        repo: 'acme/a',
        items: [{ issue: 20 }, { issue: 30 }],
      })
    })

    it('passes over a repo whose only spec is parked as blocked', () => {
      const { job } = pickJob({
        repos,
        snapshot: snapshot({
          'acme/a': { spec: [item(10, 'agent:blocked')] },
          'acme/b': { spec: [item(4)] },
        }),
      })
      expect(job).toEqual({
        kind: 'spec',
        repo: 'acme/b',
        items: [{ issue: 4 }],
      })
      expect(
        pickJob({
          repos,
          snapshot: snapshot({
            'acme/a': { spec: [item(10, 'agent:blocked')] },
          }),
        }).job,
      ).toBeNull()
    })

    it('takes turns between repos at the explore and spec levels too', () => {
      const exploring = snapshot({
        'acme/a': { explore: [item(1)] },
        'acme/b': { explore: [item(1)] },
      })
      expect(
        pickJob({ repos, snapshot: exploring, cursor: 'acme/a' }).job,
      ).toMatchObject({ kind: 'explore', repo: 'acme/b' })
      const specs = snapshot({
        'acme/a': { spec: [item(1)] },
        'acme/c': { spec: [item(1)] },
      })
      expect(
        pickJob({ repos, snapshot: specs, cursor: 'acme/a' }).job,
      ).toMatchObject({ kind: 'spec', repo: 'acme/c' })
    })

    it('runs one explore and one spec job per repo at a time', () => {
      const running: Job[] = [
        { kind: 'explore', repo: 'acme/a', items: [{ issue: 1 }] },
        { kind: 'spec', repo: 'acme/b', items: [{ issue: 7 }] },
      ]
      const { job } = pickJob({
        repos,
        snapshot: snapshot({
          'acme/a': { explore: [item(3)], spec: [item(8)] },
          'acme/b': { spec: [item(9)] },
        }),
        busy: running,
      })
      expect(job).toEqual({
        kind: 'spec',
        repo: 'acme/a',
        items: [{ issue: 8 }],
      })
    })

    it('passes over a job that just found nothing to do', () => {
      const drained: Job = {
        kind: 'spec',
        repo: 'acme/a',
        items: [{ issue: 20 }],
      }
      const { job } = pickJob({
        repos,
        snapshot: snapshot({
          'acme/a': { spec: [item(20)] },
          'acme/b': { spec: [item(4)] },
        }),
        idle: [drained],
      })
      expect(job).toEqual({
        kind: 'spec',
        repo: 'acme/b',
        items: [{ issue: 4 }],
      })
    })

    it('picks a job again once what it would work has changed', () => {
      const drained: Job = {
        kind: 'spec',
        repo: 'acme/a',
        items: [{ issue: 20 }],
      }
      const { job } = pickJob({
        repos,
        snapshot: snapshot({ 'acme/a': { spec: [item(20), item(21)] } }),
        idle: [drained],
      })
      expect(job).toEqual({
        kind: 'spec',
        repo: 'acme/a',
        items: [{ issue: 20 }, { issue: 21 }],
      })
    })
  })
})
