import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { MIGRATIONS, openStore, SCHEMA_VERSION, type Store } from './store'

let dir: string
let file: string
let store: Store
let clock: number

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-store-'))
  file = path.join(dir, 'factory.db')
  clock = Date.parse('2026-12-08T10:00:00Z')
  store = openStore(file, { now: () => new Date((clock += 1000)) })
})

afterEach(() => {
  store.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('schema', () => {
  it('migrates an empty file to the current version', () => {
    store.close()
    const db = new DatabaseSync(file)
    const version = db.prepare('PRAGMA user_version').get() as {
      user_version: number
    }
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => (row as { name: string }).name)
    db.close()
    expect(version.user_version).toBe(SCHEMA_VERSION)
    expect(tables).toEqual(
      expect.arrayContaining(['repos', 'jobs', 'events', 'commands']),
    )
    store = openStore(file)
  })

  it('opens an existing store without losing its data', () => {
    store.addRepo({ repo: 'acme/web' })
    store.close()
    store = openStore(file)
    expect(store.listRepos().map(({ repo }) => repo)).toEqual(['acme/web'])
  })
})

describe('the registry', () => {
  it('adds a repo as active with no overrides', () => {
    const added = store.addRepo({ repo: 'acme/web' })
    expect(added).toMatchObject({
      repo: 'acme/web',
      state: 'active',
      disabledReason: null,
      overrides: {},
      extraInstructions: null,
      model: null,
    })
    expect(store.getRepo('acme/web')).toEqual(added)
  })

  it('keeps overrides, extra instructions and the model', () => {
    store.addRepo({
      repo: 'acme/web',
      overrides: { test: 'npm run test:ci', devServer: 'make dev' },
      extraInstructions: 'Use the design system.',
      model: 'claude-sonnet-5-5',
    })
    expect(store.getRepo('acme/web')).toMatchObject({
      overrides: { test: 'npm run test:ci', devServer: 'make dev' },
      extraInstructions: 'Use the design system.',
      model: 'claude-sonnet-5-5',
    })
  })

  it('refuses a repo that is already registered, in any case', () => {
    store.addRepo({ repo: 'acme/web' })
    expect(() => store.addRepo({ repo: 'Acme/Web' })).toThrow(
      /already registered/,
    )
  })

  it('finds a repo whatever its case', () => {
    store.addRepo({ repo: 'Acme/Web' })
    expect(store.getRepo('acme/web')?.repo).toBe('Acme/Web')
  })

  it('lists repos by name', () => {
    store.addRepo({ repo: 'acme/zeta' })
    store.addRepo({ repo: 'acme/alpha' })
    expect(store.listRepos().map(({ repo }) => repo)).toEqual([
      'acme/alpha',
      'acme/zeta',
    ])
  })

  it('removes a repo', () => {
    store.addRepo({ repo: 'acme/web' })
    expect(store.removeRepo('acme/web')).toBe(true)
    expect(store.getRepo('acme/web')).toBeUndefined()
    expect(store.removeRepo('acme/web')).toBe(false)
  })

  it('pauses, disables with a reason and resumes', () => {
    store.addRepo({ repo: 'acme/web' })
    store.setRepoState('acme/web', 'paused')
    expect(store.getRepo('acme/web')?.state).toBe('paused')
    store.setRepoState('acme/web', 'disabled', 'No write access')
    expect(store.getRepo('acme/web')).toMatchObject({
      state: 'disabled',
      disabledReason: 'No write access',
    })
    store.setRepoState('acme/web', 'active')
    expect(store.getRepo('acme/web')).toMatchObject({
      state: 'active',
      disabledReason: null,
    })
  })

  it('updates a repo field by field, and clears a field set to null', () => {
    store.addRepo({
      repo: 'acme/web',
      overrides: { test: 'a', build: 'b' },
      model: 'm',
    })
    const before = store.getRepo('acme/web')!
    store.updateRepo('acme/web', {
      overrides: { build: 'c', install: null },
      extraInstructions: 'x',
    })
    store.updateRepo('acme/web', { overrides: { test: null }, model: null })
    const after = store.getRepo('acme/web')!
    expect(after).toMatchObject({
      overrides: { build: 'c' },
      extraInstructions: 'x',
      model: null,
    })
    expect(after.updatedAt > before.updatedAt).toBe(true)
  })

  it('fails to change a repo that is not registered', () => {
    expect(() => store.setRepoState('acme/none', 'paused')).toThrow(
      /not registered/,
    )
    expect(() => store.updateRepo('acme/none', { model: 'm' })).toThrow(
      /not registered/,
    )
  })
})

describe('jobs and events', () => {
  it('records a job from start to finish', () => {
    store.startJob({
      id: 'job-1',
      repo: 'acme/web',
      kind: 'implement',
      items: [{ issue: 12 }],
      runDir: '/runs/job-1',
    })
    expect(store.getJob('job-1')).toMatchObject({
      status: 'running',
      items: [{ issue: 12 }],
      runDir: '/runs/job-1',
      finishedAt: null,
      outcome: null,
    })
    store.finishJob('job-1', { status: 'succeeded', outcome: 'Opened #40' })
    const job = store.getJob('job-1')!
    expect(job).toMatchObject({ status: 'succeeded', outcome: 'Opened #40' })
    expect(job.finishedAt! > job.startedAt!).toBe(true)
  })

  it('lists jobs newest first, per repo', () => {
    store.startJob({
      id: 'a',
      repo: 'acme/web',
      kind: 'implement',
      items: [{ issue: 1 }],
    })
    store.startJob({
      id: 'b',
      repo: 'acme/api',
      kind: 'review',
      items: [{ pr: 2 }],
    })
    store.startJob({ id: 'c', repo: 'acme/web', kind: 'explore', items: [] })
    expect(store.listJobs().map(({ id }) => id)).toEqual(['c', 'b', 'a'])
    expect(store.listJobs({ repo: 'acme/web' }).map(({ id }) => id)).toEqual([
      'c',
      'a',
    ])
    expect(store.listJobs({ limit: 1 }).map(({ id }) => id)).toEqual(['c'])
  })

  it('records a job’s events in order', () => {
    store.startJob({
      id: 'a',
      repo: 'acme/web',
      kind: 'implement',
      items: [{ issue: 1 }],
    })
    store.recordEvent('a', 'info', 'Preparing the worktree')
    store.recordEvent('a', 'error', 'npm ci failed')
    expect(
      store.listEvents('a').map(({ level, message }) => [level, message]),
    ).toEqual([
      ['info', 'Preparing the worktree'],
      ['error', 'npm ci failed'],
    ])
  })

  it('records the daemon’s own events apart from any job’s', () => {
    store.startJob({
      id: 'a',
      repo: 'acme/web',
      kind: 'review',
      items: [{ pr: 1 }],
    })
    store.recordEvent('a', 'info', 'Reviewing')
    store.recordEvent(null, 'info', 'Tick: review acme/web#1')
    store.recordEvent(null, 'warn', 'Tick failed: gh timed out')
    expect(store.listEvents('a').map(({ message }) => message)).toEqual([
      'Reviewing',
    ])
    expect(
      store.listDaemonEvents().map(({ jobId, message }) => [jobId, message]),
    ).toEqual([
      [null, 'Tick failed: gh timed out'],
      [null, 'Tick: review acme/web#1'],
    ])
    expect(store.listDaemonEvents({ limit: 1 })).toHaveLength(1)
  })

  it('parks the jobs a dead daemon left running as blocked', () => {
    store.startJob({
      id: 'a',
      repo: 'acme/web',
      kind: 'review',
      items: [{ pr: 1 }],
    })
    store.startJob({
      id: 'b',
      repo: 'acme/web',
      kind: 'implement',
      items: [{ issue: 2 }],
    })
    store.finishJob('b', { status: 'succeeded', outcome: 'Opened #3' })
    const parked = store.abandonRunningJobs('The factory stopped mid-run.')
    expect(parked.map(({ id }) => id)).toEqual(['a'])
    expect(store.getJob('a')).toMatchObject({
      status: 'blocked',
      outcome: 'The factory stopped mid-run.',
    })
    expect(store.getJob('a')!.finishedAt).not.toBeNull()
    expect(store.getJob('b')).toMatchObject({ status: 'succeeded' })
  })
})

describe('migrating a version 1 store', () => {
  it('keeps its job events and lets the daemon record its own', () => {
    store.close()
    fs.rmSync(file)
    const db = new DatabaseSync(file)
    db.exec(MIGRATIONS[0])
    db.exec('PRAGMA user_version = 1')
    db.exec(
      `INSERT INTO jobs (id, repo, kind, status, seq) VALUES ('a', 'acme/web', 'implement', 'running', 1);
       INSERT INTO events (job_id, at, level, message) VALUES ('a', '2026-12-08T10:00:00Z', 'info', 'Old');`,
    )
    db.close()
    store = openStore(file)
    store.recordEvent(null, 'info', 'Started')
    expect(store.listEvents('a').map(({ message }) => message)).toEqual(['Old'])
    expect(store.listDaemonEvents().map(({ message }) => message)).toEqual([
      'Started',
    ])
  })
})

describe('migrating a version 2 store', () => {
  it('types the bare item numbers its jobs recorded', () => {
    store.close()
    fs.rmSync(file)
    const db = new DatabaseSync(file)
    db.exec(MIGRATIONS[0])
    db.exec(MIGRATIONS[1])
    db.exec('PRAGMA user_version = 2')
    db.exec(
      `INSERT INTO jobs (id, repo, kind, items, status, seq) VALUES
         ('r', 'acme/web', 'review', '[17]', 'succeeded', 1),
         ('i', 'acme/web', 'implement', '[17]', 'succeeded', 2),
         ('s', 'acme/web', 'spec', '[4,9]', 'succeeded', 3),
         ('e', 'acme/web', 'explore', '[]', 'nothing-to-do', 4);`,
    )
    db.close()
    store = openStore(file)
    expect(store.getJob('r')!.items).toEqual([{ pr: 17 }])
    expect(store.getJob('i')!.items).toEqual([{ issue: 17 }])
    expect(store.getJob('s')!.items).toEqual([{ issue: 4 }, { issue: 9 }])
    expect(store.getJob('e')!.items).toEqual([])
  })
})

describe('commands', () => {
  it('queues run-job commands and consumes them once, oldest first', () => {
    const first = store.enqueueCommand({
      kind: 'run-job',
      repo: 'acme/web',
      payload: { kind: 'implement', issue: 3 },
    })
    store.enqueueCommand({
      kind: 'run-job',
      repo: 'acme/api',
      payload: { kind: 'explore' },
    })
    expect(store.pendingCommands().map(({ repo }) => repo)).toEqual([
      'acme/web',
      'acme/api',
    ])
    expect(store.pendingCommands()[0].payload).toEqual({
      kind: 'implement',
      issue: 3,
    })
    store.consumeCommand(first.id, 'Ran job job-1')
    expect(store.pendingCommands().map(({ repo }) => repo)).toEqual([
      'acme/api',
    ])
  })

  it('keeps the consumed time when the result is recorded again', () => {
    let clock = new Date('2026-12-08T10:00:00.000Z')
    store.close()
    store = openStore(path.join(dir, 'factory.db'), { now: () => clock })
    const command = store.enqueueCommand({
      kind: 'run-job',
      repo: 'acme/web',
      payload: { kind: 'explore' },
    })
    store.consumeCommand(command.id, 'Started')
    clock = new Date('2026-12-08T10:30:00.000Z')
    store.consumeCommand(command.id, 'succeeded')
    expect(store.pendingCommands()).toEqual([])
    expect(store.getCommand(command.id)).toMatchObject({
      consumedAt: '2026-12-08T10:00:00.000Z',
      result: 'succeeded',
    })
  })
})
