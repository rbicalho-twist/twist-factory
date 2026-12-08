import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { Gh, LabelChange, Target } from './gh'
import { openStore, type Store } from './store/store'
import type { JobRecord } from './store/types'
import { staleNotice, sweepStale, sweepStaleIssues } from './sweep'

describe('staleNotice', () => {
  it('tells a PR to re-add agent:review', () => {
    expect(staleNotice()).toContain('Re-add `agent:review` to retry.')
  })

  it('is a status line, so no later agent reads it as part of the ticket', () => {
    expect(staleNotice()).toContain('<!-- factory:status -->')
  })
})

type Call =
  | { kind: 'labels'; target: Target; change: LabelChange }
  | { kind: 'comment'; target: Target; body: string }

const fakeGh = (inProgress: number[]) => {
  const calls: Call[] = []
  const listed: string[][] = []
  const gh: Gh = {
    repo: 'acme/web',
    text: () => Promise.reject(new Error('not used')),
    json: <T>(args: readonly string[]) => {
      listed.push([...args])
      return Promise.resolve(
        inProgress.map((number) => ({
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
    const { gh, calls } = fakeGh([])
    expect(await sweepStale(gh)).toBe(0)
    expect(calls).toEqual([])
  })

  it('lists only open PRs labelled agent:in-progress', async () => {
    const { gh, listed } = fakeGh([])
    await sweepStale(gh)
    expect(listed.map((args) => args.slice(0, 2).join(' '))).toEqual([
      'pr list',
    ])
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

  it('swaps agent:in-progress for agent:blocked on every PR and says why', async () => {
    const { gh, calls } = fakeGh([7])
    expect(await sweepStale(gh)).toBe(1)
    expect(calls).toEqual([
      {
        kind: 'labels',
        target: { kind: 'pr', number: 7 },
        change: { remove: ['agent:in-progress'], add: ['agent:blocked'] },
      },
      {
        kind: 'comment',
        target: { kind: 'pr', number: 7 },
        body: staleNotice(),
      },
    ])
  })
})

describe('sweepStaleIssues', () => {
  let dir: string
  let store: Store

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-sweep-'))
    store = openStore(path.join(dir, 'factory.db'))
    store.addRepo({ repo: 'acme/web' })
  })

  afterEach(() => {
    store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const inProgress = (title: string) => {
    const issue = store.createIssue({
      repo: 'acme/web',
      title,
      description: '',
    })
    store.setIssueStatus(issue.id, 'ready', 'in-progress')
    return issue
  }

  /** The jobs a dead daemon left running, as startup finds them. */
  const abandoned = (id: string, issue: number): JobRecord[] => {
    store.startJob({
      id,
      repo: 'acme/web',
      kind: 'implement',
      items: [{ issue }],
    })
    return store.abandonRunningJobs('Stopped.')
  }

  it('parks nothing when no issue is in progress', () => {
    store.createIssue({ repo: 'acme/web', title: 'Ready', description: '' })
    expect(sweepStaleIssues(store, [])).toEqual([])
    expect(store.getIssue(1)?.status).toBe('ready')
  })

  it('moves every in-progress issue to blocked with an error entry saying how to retry', () => {
    const held = inProgress('Held')
    const orphan = inProgress('Orphan')
    const swept = sweepStaleIssues(store, abandoned('job-1', held.id))
    expect(swept.map(({ id }) => id)).toEqual([held.id, orphan.id])
    for (const { id } of [held, orphan]) {
      expect(store.getIssue(id)?.status).toBe('blocked')
    }
    const [entry] = store.listActivity(held.id)
    expect(entry).toMatchObject({ kind: 'error', jobId: 'job-1' })
    expect(entry.body).toContain('job `job-1`')
    expect(entry.body).toContain(
      'Set it back to `ready` on the dashboard to retry.',
    )
    expect(store.listActivity(orphan.id)).toMatchObject([
      { kind: 'error', jobId: null },
    ])
  })

  it('names an explore batch as the holder, and tells its issues to go back to explore', () => {
    const held = inProgress('Held')
    store.startJob({
      id: 'explore-1',
      repo: 'acme/web',
      kind: 'explore',
      items: [{ issue: held.id }],
    })
    sweepStaleIssues(store, store.abandonRunningJobs('Stopped.'))
    const [entry] = store.listActivity(held.id)
    expect(entry).toMatchObject({ kind: 'error', jobId: 'explore-1' })
    expect(entry.body).toContain(
      'Set it back to `explore` on the dashboard to retry.',
    )
  })

  it('names a decomposing spec job as the holder, and tells the spec to go back to spec', () => {
    const held = inProgress('Spec')
    store.startJob({
      id: 'spec-1',
      repo: 'acme/web',
      kind: 'spec',
      items: [{ issue: held.id }],
    })
    sweepStaleIssues(store, store.abandonRunningJobs('Stopped.'))
    const [entry] = store.listActivity(held.id)
    expect(entry).toMatchObject({ kind: 'error', jobId: 'spec-1' })
    expect(entry.body).toContain(
      'Set it back to `spec` on the dashboard to retry.',
    )
  })

  it('tells a spec child to go back to queued', () => {
    const spec = store.createIssue({
      repo: 'acme/web',
      title: 'Spec',
      description: '',
    })
    const [child] = store.createSpecChildren(spec.id, [
      { title: 'Child', description: '', position: 1, dependsOn: [] },
    ])
    store.setIssueStatus(child.id, 'queued', 'in-progress')
    store.startJob({
      id: 'spec-2',
      repo: 'acme/web',
      kind: 'spec',
      items: [{ issue: spec.id }, { issue: child.id }],
    })
    sweepStaleIssues(store, store.abandonRunningJobs('Stopped.'))
    expect(store.getIssue(spec.id)?.status).toBe('ready')
    expect(store.listActivity(child.id)).toMatchObject([
      { kind: 'error', jobId: 'spec-2' },
    ])
    expect(store.listActivity(child.id)[0].body).toContain(
      'Set it back to `queued` on the dashboard to retry.',
    )
  })
})
