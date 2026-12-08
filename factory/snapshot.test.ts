import { describe, expect, it } from 'vitest'

import { isStillWanted, takeSnapshot, type GhRun } from './snapshot'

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
  it('makes one search per trigger label across every repo', async () => {
    const { gh, calls } = fakeGh(() => [])
    await takeSnapshot(gh, repos)
    expect(calls).toHaveLength(2)
    const [prs, issues] = calls.map(({ args }) => args)
    expect(prs.slice(0, 2)).toEqual(['search', 'prs'])
    expect(issues.slice(0, 2)).toEqual(['search', 'issues'])
    for (const args of [prs, issues]) {
      expect(args).toEqual(
        expect.arrayContaining(['--state', 'open', '--repo', 'acme/a']),
      )
      expect(args).toEqual(expect.arrayContaining(['--repo', 'acme/b']))
    }
    expect(prs).toEqual(expect.arrayContaining(['--label', 'agent:review']))
    expect(issues).toEqual(
      expect.arrayContaining(['--label', 'agent:implement']),
    )
  })

  it('groups what it finds by repo', async () => {
    const { gh } = fakeGh(({ args }) =>
      args[1] === 'prs'
        ? [searchResult('acme/b', 4, 'agent:review')]
        : [
            searchResult('acme/a', 7, 'agent:implement'),
            searchResult('acme/a', 2, 'agent:implement', 'agent:in-progress'),
          ],
    )
    const { snapshot, source } = await takeSnapshot(gh, repos)
    expect(source).toBe('search')
    expect(
      snapshot.get('acme/a')?.implement.map(({ number }) => number),
    ).toEqual([7, 2])
    expect(snapshot.get('acme/a')?.implement[1].labels).toContain(
      'agent:in-progress',
    )
    expect(snapshot.get('acme/b')?.review.map(({ number }) => number)).toEqual([
      4,
    ])
    expect(snapshot.get('acme/b')?.implement).toEqual([])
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
    expect(lists.map(({ args, repo }) => `${repo} ${args[0]}`)).toEqual([
      'acme/a pr',
      'acme/a issue',
      'acme/b pr',
      'acme/b issue',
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
  const job = { kind: 'review', repo: 'acme/a', number: 4 } as const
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
    await isStillWanted(gh, { kind: 'implement', repo: 'acme/b', number: 9 })
    expect(calls[0]).toMatchObject({
      args: ['issue', 'view', '9', '--json', 'state,labels'],
      repo: 'acme/b',
    })
  })
})
