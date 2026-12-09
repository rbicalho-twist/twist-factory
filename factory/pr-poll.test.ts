import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { pollPrs } from './pr-poll'
import type { GhRun } from './snapshot'
import { openStore, type IssueStatus, type Store } from './store/store'

type Call = { args: readonly string[]; repo?: string }

let dir: string
let store: Store

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-pr-poll-'))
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

/** A PR as the fake lists it: a bare state, or more fields. */
type FakePr =
  string | { state?: string; isDraft?: boolean; labels?: readonly string[] }

/** A `gh` that answers `pr list` with the given PRs, per repo. Open PRs default to ready, with no labels. */
const fakeGh = (
  states: Record<string, Record<number, FakePr>>,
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
        Object.entries(repoStates).map(([number, pr]) => {
          const fields = typeof pr === 'string' ? { state: pr } : pr
          return {
            number: Number(number),
            state: fields.state ?? 'OPEN',
            isDraft: fields.isDraft ?? false,
            labels: (fields.labels ?? []).map((name) => ({ name })),
          }
        }),
      ),
    )
  }
  return { gh, calls }
}

/** An issue in `status` with PR `pr`. */
const withPr = (
  status: IssueStatus,
  title: string,
  pr: number,
  repo = 'acme/web',
) => {
  const issue = store.createIssue({ repo, title, description: '' })
  store.setIssueStatus(issue.id, 'ready', status)
  store.setIssuePr(issue.id, pr)
  return issue.id
}

/** An issue whose PR is open and waiting for the agent's review. */
const inReview = (title: string, pr: number, repo = 'acme/web') =>
  withPr('in-review', title, pr, repo)

const AGENT_REVIEW = { isDraft: true, labels: ['agent:review'] }

describe('pollPrs', () => {
  it('makes no gh call when no issue is in review', async () => {
    store.createIssue({ repo: 'acme/web', title: 'Ready', description: '' })
    const { gh, calls } = fakeGh({})
    expect(await pollPrs(gh, store)).toEqual({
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
    await pollPrs(gh, store)
    expect(calls).toHaveLength(1)
    const [{ args, repo }] = calls
    expect(repo).toBe('acme/web')
    expect(args.slice(0, 2)).toEqual(['pr', 'list'])
    expect(args).toEqual(
      expect.arrayContaining([
        '--state',
        'all',
        '--json',
        'number,state,isDraft,labels',
      ]),
    )
  })

  it('looks back as far as the oldest issue in review, so the list covers its PRs', async () => {
    inReview('One', 4)
    const { gh, calls } = fakeGh({ 'acme/web': {} })
    await pollPrs(gh, store)
    const { args } = calls[0]
    expect(args[args.indexOf('--search') + 1]).toBe('created:>=2026-12-07')
  })

  it('moves a merged PR to done, a closed one to wontfix, and leaves one under agent review', async () => {
    const merged = inReview('Merged', 4)
    const closed = inReview('Closed', 5)
    const open = inReview('Open', 6)
    const missing = inReview('Unlisted', 7)
    const { gh } = fakeGh({
      'acme/web': { 4: 'MERGED', 5: 'CLOSED', 6: AGENT_REVIEW, 12: 'MERGED' },
    })
    const { moves, unlisted } = await pollPrs(gh, store)
    expect(moves.map(({ issue, pr, to }) => [issue.id, pr, to])).toEqual([
      [merged, 4, 'done'],
      [closed, 5, 'wontfix'],
    ])
    expect(unlisted.map(({ issue, pr }) => [issue.id, pr])).toEqual([
      [missing, 7],
    ])
    expect(store.getIssue(merged)?.status).toBe('done')
    expect(store.getIssue(closed)?.status).toBe('wontfix')
    expect(store.getIssue(open)?.status).toBe('in-review')
    expect(store.getIssue(missing)?.status).toBe('in-review')
  })

  it('records why a closed PR dropped its issue, and nothing for a merged one', async () => {
    const merged = inReview('Merged', 4)
    const closed = inReview('Closed', 5)
    const { gh } = fakeGh({ 'acme/web': { 4: 'MERGED', 5: 'CLOSED' } })
    await pollPrs(gh, store)
    expect(store.listActivity(merged)).toEqual([])
    const [entry] = store.listActivity(closed)
    expect(entry).toMatchObject({ kind: 'status', jobId: null })
    expect(entry.body).toBe(
      'PR #5 was closed without merging, so this issue is now `wontfix`. Set it back to `ready` on the dashboard to build it again.',
    )
  })

  it('moves a spec child whose PR closed to needs-human: its dependants wait on a decision', async () => {
    const spec = store.createIssue({
      repo: 'acme/web',
      title: 'Spec',
      description: '',
    })
    store.setIssueStatus(spec.id, 'ready', 'spec')
    const [child] = store.createSpecChildren(spec.id, [
      { title: 'Schema', description: '', position: 1, dependsOn: [] },
    ])
    store.setIssueStatus(child.id, 'queued', 'in-review')
    store.setIssuePr(child.id, 5)
    const { gh } = fakeGh({ 'acme/web': { 5: 'CLOSED' } })
    const { moves } = await pollPrs(gh, store)
    expect(moves.map(({ to }) => to)).toEqual(['needs-human'])
    expect(store.getIssue(child.id)?.status).toBe('needs-human')
    const [entry] = store.listActivity(child.id)
    expect(entry.body).toContain('PR #5 was closed without merging.')
    expect(entry.body).toContain('Set it back to `queued` on the dashboard')
  })

  it('leaves an issue the operator moved while gh ran', async () => {
    const id = inReview('Merged', 4)
    const { gh } = fakeGh({ 'acme/web': { 4: 'MERGED' } }, () =>
      store.setIssueStatus(id, 'in-review', 'hold'),
    )
    expect((await pollPrs(gh, store)).moves).toEqual([])
    expect(store.getIssue(id)?.status).toBe('hold')
    expect(store.listActivity(id)).toEqual([])
  })

  it('reports a repo whose list failed, and still polls the others', async () => {
    inReview('Web', 4)
    const api = inReview('Api', 4, 'acme/api')
    const { gh, calls } = fakeGh({ 'acme/api': { 4: 'MERGED' } })
    const { moves, failures } = await pollPrs(gh, store)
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
    await pollPrs(gh, store)
    expect(calls).toEqual([])
  })

  it('moves an issue to human-review once its PR is ready with no agent label', async () => {
    const id = inReview('Reviewed', 4)
    const { gh } = fakeGh({ 'acme/web': { 4: 'OPEN' } })
    const { moves } = await pollPrs(gh, store)
    expect(moves.map(({ pr, to }) => [pr, to])).toEqual([[4, 'human-review']])
    expect(store.getIssue(id)?.status).toBe('human-review')
    const [entry] = store.listActivity(id)
    expect(entry).toMatchObject({ kind: 'status', jobId: null })
    expect(entry.body).toContain('PR #4')
  })

  it('keeps an issue in review while its PR is a draft, or queued or held for review', async () => {
    const draft = inReview('Draft', 4)
    const queued = inReview('Queued', 5)
    const running = inReview('Running', 6)
    const { gh } = fakeGh({
      'acme/web': {
        4: { isDraft: true },
        5: { labels: ['agent:review'] },
        6: { labels: ['agent:in-progress'] },
      },
    })
    expect((await pollPrs(gh, store)).moves).toEqual([])
    for (const id of [draft, queued, running]) {
      expect(store.getIssue(id)?.status).toBe('in-review')
    }
  })

  it('moves an issue to blocked when its review failed, saying how to retry', async () => {
    const id = inReview('Failed', 4)
    const { gh } = fakeGh({
      'acme/web': { 4: { isDraft: true, labels: ['agent:blocked'] } },
    })
    const { moves } = await pollPrs(gh, store)
    expect(moves.map(({ to }) => to)).toEqual(['blocked'])
    expect(store.getIssue(id)?.status).toBe('blocked')
    const [entry] = store.listActivity(id)
    expect(entry.body).toContain('review of PR #4 failed')
    expect(entry.body).toContain('`agent:review`')
  })

  it('moves a human-review issue back to review when the PR asks for another', async () => {
    const id = withPr('human-review', 'Again', 4)
    const { gh } = fakeGh({ 'acme/web': { 4: { labels: ['agent:review'] } } })
    await pollPrs(gh, store)
    expect(store.getIssue(id)?.status).toBe('in-review')
  })

  it('moves a human-review issue to done once merged', async () => {
    const id = withPr('human-review', 'Merged', 4)
    const { gh } = fakeGh({ 'acme/web': { 4: 'MERGED' } })
    await pollPrs(gh, store)
    expect(store.getIssue(id)?.status).toBe('done')
  })

  it('moves a blocked review back to review when the label is put back', async () => {
    const id = withPr('blocked', 'Retried', 4)
    const { gh } = fakeGh({
      'acme/web': { 4: { labels: ['agent:review', 'agent:blocked'] } },
    })
    await pollPrs(gh, store)
    expect(store.getIssue(id)?.status).toBe('in-review')
  })

  it('leaves a blocked issue whose recorded PR was closed: it failed some later job', async () => {
    const id = withPr('blocked', 'Rebuilt', 4)
    const { gh } = fakeGh({ 'acme/web': { 4: 'CLOSED' } })
    expect((await pollPrs(gh, store)).moves).toEqual([])
    expect(store.getIssue(id)?.status).toBe('blocked')
  })

  it('leaves a blocked issue whose recorded PR is open but not asking for review: a later job failed', async () => {
    const ready = withPr('blocked', 'Ready PR', 4)
    const draft = withPr('blocked', 'Draft PR', 5)
    const { gh } = fakeGh({ 'acme/web': { 4: 'OPEN', 5: { isDraft: true } } })
    expect((await pollPrs(gh, store)).moves).toEqual([])
    expect(store.getIssue(ready)?.status).toBe('blocked')
    expect(store.getIssue(draft)?.status).toBe('blocked')
  })

  it('leaves issues the operator moved off the PR track', async () => {
    const held = withPr('hold', 'Held', 4)
    const dropped = withPr('wontfix', 'Dropped', 5)
    const { gh, calls } = fakeGh({ 'acme/web': { 4: 'OPEN', 5: 'OPEN' } })
    await pollPrs(gh, store)
    expect(calls).toEqual([])
    expect(store.getIssue(held)?.status).toBe('hold')
    expect(store.getIssue(dropped)?.status).toBe('wontfix')
  })
})
