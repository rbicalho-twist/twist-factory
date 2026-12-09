import { describe, expect, it } from 'vitest'

import {
  compareNeedsHuman,
  humanBadge,
  ISSUE_STATUSES,
  runningJobOf,
  runNowPayload,
  statusBadgeIsRedundant,
} from './issues'
import type { IssueRecord, IssueStatus, JobRecord } from './types'

const issue = (
  status: IssueStatus,
  fields: Partial<IssueRecord> = {},
): IssueRecord => ({
  id: 7,
  repo: 'acme/web',
  title: 'Title',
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
  ...fields,
})

describe('run now', () => {
  it('implements a ready issue', () => {
    expect(runNowPayload(issue('ready'))).toEqual({
      kind: 'implement',
      issue: 7,
    })
  })

  it('moves a spec on', () => {
    expect(runNowPayload(issue('spec'))).toEqual({ kind: 'spec', issue: 7 })
  })

  it("moves a queued spec child's spec on", () => {
    expect(
      runNowPayload(issue('queued', { parentId: 3, position: 1 })),
    ).toEqual({ kind: 'spec', issue: 3 })
  })

  it("runs the repo's explore batch for an explore issue", () => {
    expect(runNowPayload(issue('explore'))).toEqual({ kind: 'explore' })
  })

  it('refuses an issue in progress', () => {
    expect(runNowPayload(issue('in-progress'))).toBe(
      'LOC-7 is already in progress.',
    )
  })

  it('refuses any other status, saying how to queue it', () => {
    for (const status of [
      'hold',
      'in-review',
      'blocked',
      'needs-human',
      'done',
      'wontfix',
      'duplicate',
    ] as const) {
      expect(runNowPayload(issue(status)), status).toBe(
        `LOC-7 is \`${status}\`. Set it to \`ready\`, \`explore\` or \`spec\` to run a job on it.`,
      )
    }
  })
})

describe('status badge', () => {
  it('repeats the column for in-progress, in-review and done', () => {
    expect(statusBadgeIsRedundant('in-progress')).toBe(true)
    expect(statusBadgeIsRedundant('in-review')).toBe(true)
    expect(statusBadgeIsRedundant('done')).toBe(true)
  })

  it('repeats the queue for ready and queued, which wait for a job', () => {
    expect(statusBadgeIsRedundant('ready')).toBe(true)
    expect(statusBadgeIsRedundant('queued')).toBe(true)
  })

  it('leaves Needs human cards to their own badge', () => {
    expect(statusBadgeIsRedundant('human-review')).toBe(true)
    expect(statusBadgeIsRedundant('blocked')).toBe(true)
    expect(statusBadgeIsRedundant('needs-human')).toBe(true)
  })

  it('shows on every other status', () => {
    expect(
      ISSUE_STATUSES.filter((status) => !statusBadgeIsRedundant(status)),
    ).toEqual(['hold', 'explore', 'spec', 'wontfix', 'duplicate'])
  })
})

describe('needs human badge', () => {
  const job = (kind: JobRecord['kind'], status: JobRecord['status']) => ({
    kind,
    status,
  })

  it('asks for a PR review or a decision', () => {
    expect(humanBadge(issue('human-review', { prNumber: 4 }), null)).toBe(
      'Review PR',
    )
    expect(humanBadge(issue('needs-human'), null)).toBe('Needs decision')
  })

  it('names the job that failed', () => {
    expect(humanBadge(issue('blocked'), job('implement', 'failed'))).toBe(
      'Implement failed',
    )
    expect(humanBadge(issue('blocked'), job('explore', 'blocked'))).toBe(
      'Explore failed',
    )
  })

  it('blames the review when the issue’s own last job succeeded and it has a PR', () => {
    expect(
      humanBadge(
        issue('blocked', { prNumber: 4 }),
        job('implement', 'succeeded'),
      ),
    ).toBe('Review failed')
    expect(humanBadge(issue('blocked'), null)).toBe('Failed')
  })

  it('has none outside Needs human', () => {
    expect(humanBadge(issue('in-review', { prNumber: 4 }), null)).toBeNull()
  })
})

describe('needs human order', () => {
  it('puts failures, then decisions, then PRs to review', () => {
    const order = (['human-review', 'needs-human', 'blocked'] as const)
      .map((status) => issue(status))
      .sort(compareNeedsHuman)
      .map(({ status }) => status)
    expect(order).toEqual(['blocked', 'needs-human', 'human-review'])
  })
})

describe('running job', () => {
  const job = (
    id: string,
    items: JobRecord['items'],
    fields: Partial<JobRecord> = {},
  ): JobRecord => ({
    id,
    repo: 'acme/web',
    kind: 'implement',
    items,
    status: 'running',
    startedAt: '2026-12-08T10:00:00.000Z',
    finishedAt: null,
    runDir: null,
    outcome: null,
    ...fields,
  })

  it('finds a job working the issue', () => {
    const running = [job('other', [{ issue: 8 }]), job('mine', [{ issue: 7 }])]
    expect(runningJobOf(issue('in-progress'), running)?.id).toBe('mine')
  })

  it("finds a review of the issue's PR in the same repo", () => {
    const running = [
      job('elsewhere', [{ pr: 12 }], { kind: 'review', repo: 'acme/api' }),
      job('review', [{ pr: 12 }], { kind: 'review', repo: 'Acme/Web' }),
    ]
    expect(
      runningJobOf(issue('in-review', { prNumber: 12 }), running)?.id,
    ).toBe('review')
  })

  it('takes the first match, the running list being newest first', () => {
    const running = [
      job('review', [{ pr: 12 }], { kind: 'review' }),
      job('explore', [{ issue: 7 }], { kind: 'explore' }),
    ]
    expect(
      runningJobOf(issue('in-review', { prNumber: 12 }), running)?.id,
    ).toBe('review')
  })

  it('is null when nothing works the issue', () => {
    const running = [job('pr-number-clash', [{ pr: 7 }])]
    expect(runningJobOf(issue('ready'), running)).toBeNull()
  })
})
