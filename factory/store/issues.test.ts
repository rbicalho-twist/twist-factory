import { describe, expect, it } from 'vitest'

import { runNowPayload } from './issues'
import type { IssueRecord, IssueStatus } from './types'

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
