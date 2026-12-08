import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { pollMerges } from './merge-poll'
import type { GhRun } from './snapshot'
import { openStore, type Store } from './store/store'

type Call = { args: readonly string[]; repo?: string }

let dir: string
let store: Store

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-merge-poll-'))
  store = openStore(path.join(dir, 'factory.db'), {
    now: () => new Date('2026-12-08T10:00:00Z'),
  })
  store.addRepo({ repo: 'acme/web' })
  store.addRepo({ repo: 'acme/api' })
})

afterEach(() => {
  store.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

/** A `gh` that answers `pr list` with the given PR states, per repo. */
const fakeGh = (
  states: Record<string, Record<number, string>>,
  during?: (call: Call) => void,
) => {
  const calls: Call[] = []
  const gh: GhRun = (args, options = {}) => {
    const call = { args, repo: options.repo }
    calls.push(call)
    during?.(call)
    const repoStates = states[options.repo ?? '']
    if (!repoStates) return Promise.reject(new Error('HTTP 404'))
    return Promise.resolve(
      JSON.stringify(
        Object.entries(repoStates).map(([number, state]) => ({
          number: Number(number),
          state,
        })),
      ),
    )
  }
  return { gh, calls }
}

/** An issue whose PR is open and waiting for review. */
const inReview = (title: string, pr: number, repo = 'acme/web') => {
  const issue = store.createIssue({ repo, title, description: '' })
  store.setIssueStatus(issue.id, 'ready', 'in-review')
  store.setIssuePr(issue.id, pr)
  return issue.id
}

describe('pollMerges', () => {
  it('makes no gh call when no issue is in review', async () => {
    store.createIssue({ repo: 'acme/web', title: 'Ready', description: '' })
    const { gh, calls } = fakeGh({})
    expect(await pollMerges(gh, store)).toEqual({
      moves: [],
      failures: [],
      unlisted: [],
    })
    expect(calls).toEqual([])
  })

  it('lists every PR state once per repo with issues in review, and no other repo', async () => {
    inReview('One', 4)
    inReview('Two', 9)
    const { gh, calls } = fakeGh({ 'acme/web': {} })
    await pollMerges(gh, store)
    expect(calls).toHaveLength(1)
    const [{ args, repo }] = calls
    expect(repo).toBe('acme/web')
    expect(args.slice(0, 2)).toEqual(['pr', 'list'])
    expect(args).toEqual(
      expect.arrayContaining(['--state', 'all', '--json', 'number,state']),
    )
  })

  it('looks back as far as the oldest issue in review, so the list covers its PRs', async () => {
    inReview('One', 4)
    const { gh, calls } = fakeGh({ 'acme/web': {} })
    await pollMerges(gh, store)
    const { args } = calls[0]
    expect(args[args.indexOf('--search') + 1]).toBe('created:>=2026-12-07')
  })

  it('moves a merged PR to done, a closed one to needs-human, and leaves an open one', async () => {
    const merged = inReview('Merged', 4)
    const closed = inReview('Closed', 5)
    const open = inReview('Open', 6)
    const missing = inReview('Unlisted', 7)
    const { gh } = fakeGh({
      'acme/web': { 4: 'MERGED', 5: 'CLOSED', 6: 'OPEN', 12: 'MERGED' },
    })
    const { moves, unlisted } = await pollMerges(gh, store)
    expect(moves.map(({ issue, pr, to }) => [issue.id, pr, to])).toEqual([
      [merged, 4, 'done'],
      [closed, 5, 'needs-human'],
    ])
    expect(unlisted.map(({ issue, pr }) => [issue.id, pr])).toEqual([
      [missing, 7],
    ])
    expect(store.getIssue(merged)?.status).toBe('done')
    expect(store.getIssue(closed)?.status).toBe('needs-human')
    expect(store.getIssue(open)?.status).toBe('in-review')
    expect(store.getIssue(missing)?.status).toBe('in-review')
  })

  it('records why a closed PR needs attention, and nothing for a merged one', async () => {
    const merged = inReview('Merged', 4)
    const closed = inReview('Closed', 5)
    const { gh } = fakeGh({ 'acme/web': { 4: 'MERGED', 5: 'CLOSED' } })
    await pollMerges(gh, store)
    expect(store.listActivity(merged)).toEqual([])
    const [entry] = store.listActivity(closed)
    expect(entry).toMatchObject({ kind: 'status', jobId: null })
    expect(entry.body).toContain('PR #5 was closed without merging.')
    expect(entry.body).toContain('Set it back to `ready` on the dashboard')
  })

  it('leaves an issue the operator moved while gh ran', async () => {
    const id = inReview('Merged', 4)
    const { gh } = fakeGh({ 'acme/web': { 4: 'MERGED' } }, () =>
      store.setIssueStatus(id, 'in-review', 'hold'),
    )
    expect((await pollMerges(gh, store)).moves).toEqual([])
    expect(store.getIssue(id)?.status).toBe('hold')
    expect(store.listActivity(id)).toEqual([])
  })

  it('reports a repo whose list failed, and still polls the others', async () => {
    inReview('Web', 4)
    const api = inReview('Api', 4, 'acme/api')
    const { gh, calls } = fakeGh({ 'acme/api': { 4: 'MERGED' } })
    const { moves, failures } = await pollMerges(gh, store)
    expect(calls.map(({ repo }) => repo)).toEqual(['acme/api', 'acme/web'])
    expect(failures).toEqual([
      { repo: 'acme/web', error: new Error('HTTP 404') },
    ])
    expect(moves.map(({ issue }) => issue.id)).toEqual([api])
  })

  it('skips disabled repos', async () => {
    inReview('Web', 4)
    store.setRepoState('acme/web', 'disabled', 'Gone.')
    const { gh, calls } = fakeGh({})
    await pollMerges(gh, store)
    expect(calls).toEqual([])
  })
})
