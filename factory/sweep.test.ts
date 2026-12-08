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
    expect(staleNotice('pr', [])).toContain('Re-add `agent:review` to retry.')
  })

  it('tells an explored issue to re-add agent:explore', () => {
    expect(staleNotice('issue', [])).toContain(
      'Re-add `agent:explore` to retry.',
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
