import { describe, expect, it } from 'vitest'

import {
  addStoreIssues,
  isIssueStillReady,
  isStillWanted,
  takeSnapshot,
  type GhRun,
} from './snapshot'
import type { IssueRecord, IssueStatus } from './store/types'

type Call = { args: readonly string[]; repo?: string }

const searchResult = (repo: string, number: number, ...labels: string[]) => ({
  number,
  labels: [...labels, 'agent:x'].map((name) => ({ name })),
  repository: { nameWithOwner: repo, name: repo.split('/')[1] },
})

const listed = (number: number, ...labels: string[]) => ({
  number,
  labels: labels.map((name) => ({ name })),
})

const fakeGh = (answer: (call: Call) => unknown) => {
  const calls: Call[] = []
  const gh: GhRun = (args, options = {}) => {
    const call = { args, repo: options.repo }
    calls.push(call)
    const result = answer(call)
    return result instanceof Error
      ? Promise.reject(result)
      : Promise.resolve(JSON.stringify(result))
  }
  return { gh, calls }
}

const repos = ['acme/a', 'acme/b']

describe('takeSnapshot', () => {
  it('makes one search per trigger label across every repo, and none for agent:implement or agent:explore', async () => {
    const { gh, calls } = fakeGh(() => [])
    await takeSnapshot(gh, repos)
    expect(calls.map(({ args }) => args.slice(0, 2).join(' '))).toEqual([
      'search prs',
      'search issues',
    ])
    const labels = calls.map(({ args }) => args[args.indexOf('--label') + 1])
    expect(labels).toEqual(['agent:review', 'agent:implement-spec'])
    for (const { args } of calls) {
      expect(args).toEqual(
        expect.arrayContaining(['--state', 'open', '--repo', 'acme/a']),
      )
      expect(args).toEqual(expect.arrayContaining(['--repo', 'acme/b']))
    }
  })

  it('groups what it finds by repo', async () => {
    const { gh } = fakeGh(({ args }) => {
      const label = args[args.indexOf('--label') + 1]
      if (label === 'agent:review') {
        return [searchResult('acme/b', 4, 'agent:review')]
      }
      return [searchResult('acme/b', 1, 'agent:implement-spec')]
    })
    const { snapshot, source } = await takeSnapshot(gh, repos)
    expect(source).toBe('search')
    expect(snapshot.get('acme/a')?.implement).toEqual([])
    expect(snapshot.get('acme/b')?.review.map(({ number }) => number)).toEqual([
      4,
    ])
    expect(snapshot.get('acme/b')?.implement).toEqual([])
    expect(snapshot.get('acme/a')?.explore).toEqual([])
    expect(snapshot.get('acme/b')?.spec.map(({ number }) => number)).toEqual([
      1,
    ])
  })

  it('makes no calls when no repo is active', async () => {
    const { gh, calls } = fakeGh(() => [])
    const { snapshot } = await takeSnapshot(gh, [])
    expect(calls).toEqual([])
    expect(snapshot.size).toBe(0)
  })

  it('lists each repo on its own when the search fails', async () => {
    const { gh, calls } = fakeGh(({ args, repo }) => {
      if (args[0] === 'search') return new Error('HTTP 422')
      if (repo === 'acme/a' && args[0] === 'pr') return [listed(5)]
      return []
    })
    const { snapshot, source } = await takeSnapshot(gh, repos)
    expect(source).toBe('list')
    expect(snapshot.get('acme/a')?.review).toEqual([{ number: 5, labels: [] }])
    const lists = calls.filter(({ args }) => args[1] === 'list')
    expect(
      lists.map(
        ({ args, repo }) =>
          `${repo} ${args[0]} ${args[args.indexOf('--label') + 1]}`,
      ),
    ).toEqual([
      'acme/a pr agent:review',
      'acme/a issue agent:implement-spec',
      'acme/b pr agent:review',
      'acme/b issue agent:implement-spec',
    ])
  })

  it('lists each repo on its own when asked to skip the search', async () => {
    const { gh, calls } = fakeGh(() => [])
    const { source } = await takeSnapshot(gh, repos, { search: false })
    expect(source).toBe('list')
    expect(calls.some(({ args }) => args[0] === 'search')).toBe(false)
  })
})

describe('isStillWanted', () => {
  const job = { kind: 'review', repo: 'acme/a', item: { pr: 4 } } as const
  const viewed = (state: string, ...labels: string[]) =>
    fakeGh(() => ({ state, labels: labels.map((name) => ({ name })) })).gh

  it('is wanted while open, labelled and not in progress', async () => {
    expect(await isStillWanted(viewed('OPEN', 'agent:review'), job)).toBe(true)
  })

  it('is not wanted once the trigger label is gone', async () => {
    expect(await isStillWanted(viewed('OPEN'), job)).toBe(false)
  })

  it('is not wanted once another job holds it', async () => {
    expect(
      await isStillWanted(
        viewed('OPEN', 'agent:review', 'agent:in-progress'),
        job,
      ),
    ).toBe(false)
  })

  it('is not wanted once closed', async () => {
    expect(await isStillWanted(viewed('MERGED', 'agent:review'), job)).toBe(
      false,
    )
  })

  it('views the item in its own repo', async () => {
    const { gh, calls } = fakeGh(() => ({ state: 'OPEN', labels: [] }))
    await isStillWanted(gh, {
      kind: 'review',
      repo: 'acme/b',
      item: { pr: 9 },
    })
    expect(calls[0]).toMatchObject({
      args: ['pr', 'view', '9', '--json', 'state,labels'],
      repo: 'acme/b',
    })
  })

  describe('a batch job', () => {
    const labelled = (...found: ReturnType<typeof listed>[]) =>
      fakeGh(() => found)

    it("lists the trigger label in the job's repo", async () => {
      const { gh, calls } = labelled(listed(3))
      await isStillWanted(gh, {
        kind: 'spec',
        repo: 'acme/b',
        items: [{ issue: 3 }],
      })
      expect(calls[0]).toMatchObject({ repo: 'acme/b' })
      expect(calls[0].args).toEqual(
        expect.arrayContaining([
          'issue',
          'list',
          '--label',
          'agent:implement-spec',
        ]),
      )
    })

    it('is wanted while every item it was picked for still wants it', async () => {
      const { gh } = labelled(listed(3), listed(5), listed(8))
      expect(
        await isStillWanted(gh, {
          kind: 'spec',
          repo: 'acme/a',
          items: [{ issue: 3 }, { issue: 5 }],
        }),
      ).toBe(true)
    })

    it('is not wanted once one of its items has lost the label', async () => {
      const { gh } = labelled(listed(3))
      expect(
        await isStillWanted(gh, {
          kind: 'spec',
          repo: 'acme/a',
          items: [{ issue: 3 }, { issue: 5 }],
        }),
      ).toBe(false)
    })

    it('is not wanted once one of its specs is parked or taken', async () => {
      const spec = {
        kind: 'spec',
        repo: 'acme/a',
        items: [{ issue: 1 }, { issue: 2 }],
      } as const
      expect(
        await isStillWanted(
          labelled(listed(1), listed(2, 'agent:blocked')).gh,
          spec,
        ),
      ).toBe(false)
      expect(
        await isStillWanted(
          labelled(listed(1, 'agent:in-progress'), listed(2)).gh,
          spec,
        ),
      ).toBe(false)
    })
  })
})

const issue = (
  id: number,
  repo: string,
  status: IssueStatus = 'ready',
): IssueRecord => ({
  id,
  repo,
  title: `Issue ${id}`,
  description: '',
  status,
  parentId: null,
  position: null,
  dependsOn: [],
  duplicateOf: null,
  prNumber: null,
  createdAt: '2026-12-08T10:00:00.000Z',
  updatedAt: '2026-12-08T10:00:00.000Z',
  statusChangedAt: '2026-12-08T10:00:00.000Z',
})

describe('addStoreIssues', () => {
  it("puts the store's ready issues in each active repo's implement queue, in any case", async () => {
    const { gh } = fakeGh(() => [])
    const { snapshot } = await takeSnapshot(gh, repos)
    const merged = addStoreIssues(snapshot, {
      implement: [
        issue(4, 'Acme/A'),
        issue(2, 'acme/a'),
        issue(5, 'acme/b'),
        issue(6, 'acme/paused'),
      ],
      explore: [],
    })
    expect(merged.get('acme/a')?.implement).toEqual([
      { number: 4, labels: [] },
      { number: 2, labels: [] },
    ])
    expect(merged.get('acme/b')?.implement).toEqual([{ number: 5, labels: [] }])
    expect(merged.has('acme/paused')).toBe(false)
    expect(snapshot.get('acme/a')?.implement).toEqual([])
  })

  it("puts the store's explore issues in each active repo's explore batch", async () => {
    const { gh } = fakeGh(() => [])
    const { snapshot } = await takeSnapshot(gh, repos)
    const merged = addStoreIssues(snapshot, {
      implement: [],
      explore: [issue(7, 'acme/b', 'explore'), issue(8, 'acme/b', 'explore')],
    })
    expect(merged.get('acme/b')?.explore).toEqual([
      { number: 7, labels: [] },
      { number: 8, labels: [] },
    ])
    expect(merged.get('acme/b')?.implement).toEqual([])
    expect(snapshot.get('acme/b')?.explore).toEqual([])
  })
})

describe('isIssueStillReady', () => {
  const job = { kind: 'implement', repo: 'acme/a', item: { issue: 3 } } as const

  it("reads the store: wanted while the issue is ready in the job's repo", () => {
    expect(isIssueStillReady(() => issue(3, 'Acme/A'), job)).toBe(true)
  })

  it('is not wanted once the operator moved it, or it is gone', () => {
    expect(isIssueStillReady(() => issue(3, 'acme/a', 'hold'), job)).toBe(false)
    expect(isIssueStillReady(() => undefined, job)).toBe(false)
  })
})
