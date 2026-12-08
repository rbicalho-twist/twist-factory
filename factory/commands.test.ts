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

const triage = (found: Snapshot = snapshot({})) =>
  triageCommands(store.pendingCommands(), repos, found, store.getIssue)

/** A `ready` issue in the store. Returns its id. */
const fileIssue = (name: string, title = 'Fix it'): number =>
  store.createIssue({ repo: name, title, description: '' }).id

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

  it("surveys the repo's open specs when no spec is named, as the daemon would", () => {
    const command = enqueue('acme/web', { kind: 'spec' })
    const { queued } = triage(
      snapshot({
        'acme/web': {
          spec: [item(9), item(4), item(6, 'agent:blocked')],
        },
      }),
    )
    expect(queued).toEqual([
      {
        commandId: command.id,
        job: {
          kind: 'spec',
          repo: 'Acme/Web',
          items: [{ issue: 4 }, { issue: 9 }],
        },
      },
    ])
  })

  it('moves a named spec on when it is open, labelled and free', () => {
    const command = enqueue('acme/web', { kind: 'spec', issue: 9 })
    const { queued } = triage(
      snapshot({ 'acme/web': { spec: [item(4), item(9)] } }),
    )
    expect(queued).toEqual([
      {
        commandId: command.id,
        job: { kind: 'spec', repo: 'Acme/Web', items: [{ issue: 9 }] },
      },
    ])
  })

  it('rejects a named spec the daemon would not pick, with the reason', () => {
    const missing = enqueue('acme/web', { kind: 'spec', issue: 2 })
    const blocked = enqueue('acme/web', { kind: 'spec', issue: 6 })
    const { queued, rejected } = triage(
      snapshot({
        'acme/web': {
          spec: [item(6, 'agent:blocked')],
        },
      }),
    )
    expect(queued).toEqual([])
    expect(rejected).toEqual([
      {
        commandId: missing.id,
        reason: 'Acme/Web#2 is not an open `agent:implement-spec` issue.',
      },
      {
        commandId: blocked.id,
        reason:
          'Acme/Web#6 is parked with `agent:blocked`. Close any tickets it wrote, then take the label off to retry.',
      },
    ])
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
    const { queued } = triage(labelled)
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
    const { queued } = triage(labelled)
    expect(pickJob({ repos, snapshot: labelled, queued }).commandId).toBe(
      first.id,
    )
  })

  it('leaves a command queued while its item is busy, and falls back to labels', () => {
    enqueue('acme/web', { kind: 'review', pr: 1 })
    const { queued } = triage(labelled)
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

  it('holds a command for a spec while that spec is being worked, then runs it', () => {
    const command = enqueue('acme/web', { kind: 'spec', issue: 8 })
    const { queued, rejected } = triage(
      snapshot({ 'acme/web': { spec: [item(8, 'agent:in-progress')] } }),
    )
    expect(rejected).toEqual([])
    const busy = [
      { kind: 'spec', repo: 'Acme/Web', items: [{ issue: 8 }] } as const,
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
