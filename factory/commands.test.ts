import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { triageCommands } from './commands'
import { pickJob, type RepoItems, type Snapshot } from './select'
import { openStore, type Store } from './store/store'
import type { RepoRecord, RepoState, RunJobPayload } from './store/types'

const repo = (name: string, state: RepoState = 'active'): RepoRecord => ({
  repo: name,
  state,
  disabledReason: state === 'disabled' ? 'no write access' : null,
  overrides: {},
  extraInstructions: null,
  model: null,
  createdAt: '2026-12-08T10:00:00.000Z',
  updatedAt: '2026-12-08T10:00:00.000Z',
})

const item = (number: number, ...labels: string[]) => ({ number, labels })

const snapshot = (byRepo: Record<string, Partial<RepoItems>>): Snapshot =>
  new Map(
    Object.entries(byRepo).map(([name, found]) => [
      name,
      { review: [], implement: [], explore: [], spec: [], ...found },
    ]),
  )

const repos = [
  repo('Acme/Web'),
  repo('acme/api'),
  repo('acme/paused', 'paused'),
  repo('acme/off', 'disabled'),
]

let dir: string
let store: Store

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-commands-'))
  store = openStore(path.join(dir, 'factory.db'))
  store.addRepo({ repo: 'Acme/Web' })
  store.addRepo({ repo: 'acme/api' })
})

afterEach(() => {
  store.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

const enqueue = (name: string, payload: RunJobPayload | unknown) =>
  store.enqueueCommand({ kind: 'run-job', repo: name, payload })

const triage = () =>
  triageCommands(store.pendingCommands(), repos, store.getIssue)

/** A `ready` issue in the store. Returns its id. */
const fileIssue = (name: string, title = 'Fix it'): number =>
  store.createIssue({ repo: name, title, description: '' }).id

/** A `spec` issue in the store. Returns its id. */
const fileSpec = (name: string): number => {
  const id = fileIssue(name, 'Build the thing')
  store.setIssueStatus(id, 'ready', 'spec')
  return id
}

describe('triageCommands', () => {
  it('turns queued run-job commands into jobs for the repo as registered, oldest first', () => {
    const review = enqueue('acme/web', { kind: 'review', pr: 7 })
    const issue = fileIssue('acme/api')
    const implement = enqueue('acme/api', { kind: 'implement', issue })
    const explore = enqueue('acme/web', { kind: 'explore' })
    expect(triage()).toEqual({
      queued: [
        {
          commandId: review.id,
          job: { kind: 'review', repo: 'Acme/Web', item: { pr: 7 } },
        },
        {
          commandId: implement.id,
          job: { kind: 'implement', repo: 'acme/api', item: { issue } },
        },
        {
          commandId: explore.id,
          job: { kind: 'explore', repo: 'Acme/Web', items: [] },
        },
      ],
      rejected: [],
    })
  })

  it("leaves the spec job to list the repo's specs when no spec is named", () => {
    const command = enqueue('acme/web', { kind: 'spec' })
    expect(triage().queued).toEqual([
      {
        commandId: command.id,
        job: { kind: 'spec', repo: 'Acme/Web', items: [] },
      },
    ])
  })

  it('moves a named local spec on when it is `spec` in that repo', () => {
    const spec = fileSpec('acme/web')
    const command = enqueue('acme/web', { kind: 'spec', issue: spec })
    expect(triage().queued).toEqual([
      {
        commandId: command.id,
        job: { kind: 'spec', repo: 'Acme/Web', items: [{ issue: spec }] },
      },
    ])
  })

  it('rejects a named spec the daemon would not work, with the reason', () => {
    const elsewhere = fileSpec('acme/api')
    const ready = fileIssue('acme/web')
    const parked = fileSpec('acme/web')
    const decomposing = fileSpec('acme/web')
    store.setIssueStatus(parked, 'spec', 'blocked')
    store.setIssueStatus(decomposing, 'spec', 'in-progress')
    const commands = [
      enqueue('acme/web', { kind: 'spec', issue: 99 }),
      enqueue('acme/web', { kind: 'spec', issue: elsewhere }),
      enqueue('acme/web', { kind: 'spec', issue: ready }),
      enqueue('acme/web', { kind: 'spec', issue: parked }),
      enqueue('acme/web', { kind: 'spec', issue: decomposing }),
    ]
    const { queued, rejected } = triage()
    expect(queued).toEqual([])
    expect(rejected).toEqual(
      [
        'LOC-99 does not exist.',
        `LOC-${elsewhere} is in acme/api, not Acme/Web.`,
        `LOC-${ready} is \`ready\`, not \`spec\`. Set it to \`spec\` on the dashboard to work it as a spec.`,
        `LOC-${parked} is \`blocked\`, not \`spec\`. Set it to \`spec\` on the dashboard to work it as a spec.`,
        `LOC-${decomposing} is already in progress.`,
      ].map((reason, index) => ({ commandId: commands[index].id, reason })),
    )
  })

  it('rejects an implement command for a local issue the daemon would not build, with the reason', () => {
    const elsewhere = fileIssue('acme/api')
    const parked = fileIssue('acme/web')
    const building = fileIssue('acme/web')
    store.setIssueStatus(parked, 'ready', 'hold')
    store.setIssueStatus(building, 'ready', 'in-progress')
    const commands = [
      enqueue('acme/web', { kind: 'implement', issue: 99 }),
      enqueue('acme/web', { kind: 'implement', issue: elsewhere }),
      enqueue('acme/web', { kind: 'implement', issue: parked }),
      enqueue('acme/web', { kind: 'implement', issue: building }),
    ]
    const { queued, rejected } = triage()
    expect(queued).toEqual([])
    expect(rejected).toEqual(
      [
        'LOC-99 does not exist.',
        `LOC-${elsewhere} is in acme/api, not Acme/Web.`,
        `LOC-${parked} is \`hold\`, not \`ready\`. Set it to \`ready\` on the dashboard to build it.`,
        `LOC-${building} is already in progress.`,
      ].map((reason, index) => ({ commandId: commands[index].id, reason })),
    )
  })

  it('rejects commands for unknown, paused and disabled repos', () => {
    const unknown = enqueue('acme/gone', { kind: 'explore' })
    const paused = enqueue('acme/paused', { kind: 'explore' })
    const disabled = enqueue('acme/off', { kind: 'explore' })
    expect(triage()).toEqual({
      queued: [],
      rejected: [
        { commandId: unknown.id, reason: 'acme/gone is not registered.' },
        { commandId: paused.id, reason: 'acme/paused is paused.' },
        {
          commandId: disabled.id,
          reason: 'acme/off is disabled: no write access',
        },
      ],
    })
  })

  it('rejects a payload it cannot read', () => {
    const commands = [
      enqueue('acme/web', null),
      enqueue('acme/web', { kind: 'deploy' }),
      enqueue('acme/web', { kind: 'review' }),
      enqueue('acme/web', { kind: 'implement', issue: -1 }),
      enqueue('acme/web', { kind: 'implement', issue: 2.5 }),
      enqueue('acme/web', { kind: 'explore', issue: 4 }),
    ]
    const { queued, rejected } = triage()
    expect(queued).toEqual([])
    expect(rejected.map(({ commandId }) => commandId)).toEqual(
      commands.map(({ id }) => id),
    )
    expect(rejected[0].reason).toMatch(/^Not a run-job payload/u)
  })
})

describe('pickJob with queued commands', () => {
  const labelled = snapshot({
    'acme/web': { review: [item(1)] },
    'acme/api': { implement: [item(2)] },
  })

  it('runs a queued command ahead of label-driven work, whatever its priority', () => {
    const command = enqueue('acme/api', { kind: 'explore' })
    const { queued } = triage()
    expect(
      pickJob({ repos, snapshot: labelled, queued, cursor: 'acme/api' }),
    ).toEqual({
      job: { kind: 'explore', repo: 'acme/api', items: [] },
      commandId: command.id,
      cursor: 'acme/api',
    })
  })

  it('runs the oldest command first', () => {
    const first = enqueue('acme/web', {
      kind: 'implement',
      issue: fileIssue('acme/web'),
    })
    enqueue('acme/api', { kind: 'review', pr: 6 })
    const { queued } = triage()
    expect(pickJob({ repos, snapshot: labelled, queued }).commandId).toBe(
      first.id,
    )
  })

  it('leaves a command queued while its item is busy, and falls back to labels', () => {
    enqueue('acme/web', { kind: 'review', pr: 1 })
    const { queued } = triage()
    const busy = [
      { kind: 'review', repo: 'acme/web', item: { pr: 1 } } as const,
    ]
    expect(pickJob({ repos, snapshot: labelled, queued, busy })).toEqual({
      job: { kind: 'implement', repo: 'acme/api', item: { issue: 2 } },
      cursor: 'acme/api',
    })
  })

  it('leaves an explore command queued while that repo is exploring', () => {
    enqueue('acme/web', { kind: 'explore' })
    const { queued } = triage()
    const busy = [
      { kind: 'explore', repo: 'acme/web', items: [{ issue: 3 }] } as const,
    ]
    expect(
      pickJob({ repos, snapshot: snapshot({}), queued, busy }).job,
    ).toBeNull()
  })

  it('holds a command for a spec while that repo is working a spec, then runs it', () => {
    const spec = fileSpec('acme/web')
    const command = enqueue('acme/web', { kind: 'spec', issue: spec })
    const { queued, rejected } = triage()
    expect(rejected).toEqual([])
    const busy = [
      { kind: 'spec', repo: 'Acme/Web', items: [{ issue: spec }] } as const,
    ]
    expect(
      pickJob({ repos, snapshot: snapshot({}), queued, busy }).job,
    ).toBeNull()
    expect(pickJob({ repos, snapshot: snapshot({}), queued }).commandId).toBe(
      command.id,
    )
  })

  it('runs a command for a job that just found nothing to do', () => {
    const command = enqueue('acme/web', { kind: 'explore' })
    const { queued } = triage()
    const idle = [{ kind: 'explore', repo: 'Acme/Web', items: [] } as const]
    expect(
      pickJob({ repos, snapshot: snapshot({}), queued, idle }).commandId,
    ).toBe(command.id)
  })
})
