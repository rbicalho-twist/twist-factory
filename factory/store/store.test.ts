import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  formatIssueId,
  MIGRATIONS,
  openStore,
  parseIssueId,
  SCHEMA_VERSION,
  type IssueStatus,
  type NewJob,
  type Store,
} from './store'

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
      expect.arrayContaining([
        'repos',
        'jobs',
        'events',
        'commands',
        'issues',
        'issue_activity',
      ]),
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

  it('lists the jobs that worked an issue, newest first, never a PR of the same number', () => {
    const start = (id: string, items: NewJob['items']) =>
      store.startJob({ id, repo: 'acme/web', kind: 'implement', items })
    start('first', [{ issue: 17 }])
    start('pr', [{ pr: 17 }])
    start('batch', [{ issue: 3 }, { issue: 17 }])
    start('other', [{ issue: 4 }])
    expect(store.listIssueJobs(17).map(({ id }) => id)).toEqual([
      'batch',
      'first',
    ])
    expect(store.listIssueJobs(99)).toEqual([])
  })

  it('finds the latest job of each issue asked about', () => {
    const start = (id: string, items: NewJob['items']) =>
      store.startJob({ id, repo: 'acme/web', kind: 'implement', items })
    start('one', [{ issue: 1 }])
    start('two', [{ issue: 1 }, { issue: 2 }])
    start('pr', [{ pr: 3 }])
    start('three', [{ issue: 3 }])
    const latest = store.latestIssueJobs([1, 2, 5])
    expect(
      Object.fromEntries([...latest].map(([issue, job]) => [issue, job.id])),
    ).toEqual({ 1: 'two', 2: 'two' })
    expect(store.latestIssueJobs([]).size).toBe(0)
  })

  it('lists the running jobs, newest first', () => {
    const start = (id: string) =>
      store.startJob({
        id,
        repo: 'acme/web',
        kind: 'implement',
        items: [{ issue: 1 }],
      })
    start('old')
    start('done')
    start('new')
    store.finishJob('done', { status: 'succeeded', outcome: 'Opened a PR' })
    expect(store.runningJobs().map(({ id }) => id)).toEqual(['new', 'old'])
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

describe('migrating a version 4 store', () => {
  it('keeps its issues and their activity, and takes human-review', () => {
    store.close()
    fs.rmSync(file)
    const db = new DatabaseSync(file)
    db.exec('PRAGMA foreign_keys = ON')
    for (const migration of MIGRATIONS.slice(0, 4)) db.exec(migration)
    db.exec('PRAGMA user_version = 4')
    db.exec(
      `INSERT INTO repos (repo, created_at, updated_at) VALUES ('acme/web', 't', 't');
       INSERT INTO issues (id, repo, title, description, status, pr_number, created_at, updated_at, status_changed_at)
         VALUES (7, 'acme/web', 'Spec', '', 'spec', NULL, 't', 't', 't'),
                (8, 'acme/web', 'Child', '', 'in-review', 12, 't', 't', 't');
       UPDATE issues SET parent_id = 7, position = 1 WHERE id = 8;
       INSERT INTO issue_activity (issue_id, job_id, kind, body, at) VALUES (8, NULL, 'status', 'Opened', 't');`,
    )
    db.close()
    store = openStore(file)
    expect(store.getIssue(8)).toMatchObject({
      parentId: 7,
      prNumber: 12,
      status: 'in-review',
    })
    expect(store.listActivity(8).map(({ body }) => body)).toEqual(['Opened'])
    expect(store.setIssueStatus(8, 'in-review', 'human-review')).toBe(true)
    expect(
      store.createIssue({ repo: 'acme/web', title: 'New', description: '' }).id,
    ).toBe(9)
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

describe('issues', () => {
  beforeEach(() => {
    store.addRepo({ repo: 'acme/web' })
  })

  const fileIssue = (title: string, repo = 'acme/web') =>
    store.createIssue({ repo, title, description: `About ${title}.` })

  it('creates every issue ready, with a global id', () => {
    store.addRepo({ repo: 'acme/api' })
    const first = fileIssue('Fix the header')
    const second = fileIssue('Add a health check', 'acme/api')
    expect(first).toMatchObject({
      id: 1,
      repo: 'acme/web',
      title: 'Fix the header',
      description: 'About Fix the header.',
      status: 'ready',
      parentId: null,
      position: null,
      dependsOn: [],
      duplicateOf: null,
      prNumber: null,
    })
    expect(second).toMatchObject({ id: 2, repo: 'acme/api', status: 'ready' })
    expect(store.getIssue(1)).toEqual(first)
  })

  it('files an issue under the repo’s registered spelling', () => {
    expect(fileIssue('Fix the header', 'Acme/Web').repo).toBe('acme/web')
  })

  it('refuses an issue for a repo that is unknown or disabled', () => {
    expect(() => fileIssue('Fix the header', 'acme/nope')).toThrow(
      /not registered/,
    )
    store.setRepoState('acme/web', 'disabled', 'No write access')
    expect(() => fileIssue('Fix the header')).toThrow(/disabled/)
  })

  it('files an issue for a paused repo', () => {
    store.setRepoState('acme/web', 'paused')
    expect(fileIssue('Fix the header').status).toBe('ready')
  })

  it('edits the title and description, field by field', () => {
    const { id, updatedAt } = fileIssue('Fix the header')
    expect(store.editIssue(id, { title: 'Fix the sticky header' })).toBe(true)
    expect(store.getIssue(id)).toMatchObject({
      title: 'Fix the sticky header',
      description: 'About Fix the header.',
    })
    expect(store.editIssue(id, { description: 'It overlaps.' })).toBe(true)
    const edited = store.getIssue(id)!
    expect(edited).toMatchObject({
      title: 'Fix the sticky header',
      description: 'It overlaps.',
    })
    expect(edited.updatedAt > updatedAt).toBe(true)
  })

  it('refuses edits while the issue is in progress', () => {
    const { id } = fileIssue('Fix the header')
    store.setIssueStatus(id, 'ready', 'in-progress')
    expect(store.editIssue(id, { title: 'Something else' })).toBe(false)
    expect(store.getIssue(id)?.title).toBe('Fix the header')
  })

  it('fails to edit an issue that does not exist', () => {
    expect(() => store.editIssue(9, { title: 'Nope' })).toThrow(
      /LOC-9 does not exist/,
    )
  })

  it('changes status when the issue is in the status expected', () => {
    const { id } = fileIssue('Fix the header')
    expect(store.setIssueStatus(id, 'ready', 'hold')).toBe(true)
    expect(store.getIssue(id)?.status).toBe('hold')
  })

  it('reports a lost race and leaves the issue alone', () => {
    const { id } = fileIssue('Fix the header')
    store.setIssueStatus(id, 'ready', 'hold')
    const before = store.getIssue(id)
    expect(store.setIssueStatus(id, 'ready', 'in-progress')).toBe(false)
    expect(store.getIssue(id)).toEqual(before)
  })

  it('reports no change for an issue that does not exist', () => {
    expect(store.setIssueStatus(9, 'ready', 'hold')).toBe(false)
  })

  it('claims the oldest ready issue first, moving it to in progress', () => {
    store.addRepo({ repo: 'acme/api' })
    const oldest = fileIssue('First')
    fileIssue('Second', 'acme/api')
    expect(store.claimNextIssue('implement')).toMatchObject({
      id: oldest.id,
      status: 'in-progress',
    })
    expect(store.claimNextIssue('implement')?.title).toBe('Second')
    expect(store.claimNextIssue('implement')).toBeUndefined()
  })

  it('claims within one repo when asked', () => {
    store.addRepo({ repo: 'acme/api' })
    fileIssue('First')
    fileIssue('Second', 'acme/api')
    expect(store.claimNextIssue('implement', { repo: 'Acme/Api' })?.title).toBe(
      'Second',
    )
  })

  it('skips issues in paused and disabled repos', () => {
    store.addRepo({ repo: 'acme/api' })
    store.addRepo({ repo: 'acme/docs' })
    fileIssue('Paused', 'acme/api')
    fileIssue('Disabled', 'acme/docs')
    fileIssue('Active')
    store.setRepoState('acme/api', 'paused')
    store.setRepoState('acme/docs', 'disabled', 'No write access')
    expect(store.claimNextIssue('implement')?.title).toBe('Active')
    expect(store.claimNextIssue('implement')).toBeUndefined()
  })

  it('skips an issue whose status changed', () => {
    const parked = fileIssue('Parked')
    fileIssue('Next')
    store.setIssueStatus(parked.id, 'ready', 'hold')
    expect(store.claimNextIssue('implement')?.title).toBe('Next')
    expect(store.getIssue(parked.id)?.status).toBe('hold')
  })

  it('lists the issues waiting for a kind of job in active repos, oldest first, without claiming them', () => {
    store.addRepo({ repo: 'acme/api' })
    store.addRepo({ repo: 'acme/docs' })
    const first = fileIssue('First')
    fileIssue('Paused', 'acme/api')
    const parked = fileIssue('Parked')
    const second = fileIssue('Second')
    store.setRepoState('acme/api', 'paused')
    store.setIssueStatus(parked.id, 'ready', 'hold')
    expect(store.listWaitingIssues('implement').map(({ id }) => id)).toEqual([
      first.id,
      second.id,
    ])
    expect(store.getIssue(first.id)?.status).toBe('ready')
  })

  it('lists the explore issues waiting for the explore batch, apart from the ready ones', () => {
    const explored = fileIssue('Explore me')
    fileIssue('Build me')
    store.setIssueStatus(explored.id, 'ready', 'explore')
    expect(store.listWaitingIssues('explore').map(({ id }) => id)).toEqual([
      explored.id,
    ])
    expect(
      store.listWaitingIssues('implement').map(({ id }) => id),
    ).not.toContain(explored.id)
  })

  it('lists the specs waiting for the spec job, but not their children', () => {
    const spec = fileIssue('Spec')
    fileIssue('Build me')
    store.setIssueStatus(spec.id, 'ready', 'spec')
    store.createSpecChildren(spec.id, [
      { title: 'Child', description: '', position: 1, dependsOn: [] },
    ])
    expect(store.listWaitingIssues('spec').map(({ id }) => id)).toEqual([
      spec.id,
    ])
  })

  it("lists a repo's open issues, oldest first, leaving out the finished ones", () => {
    store.addRepo({ repo: 'acme/api' })
    const open = fileIssue('Open')
    fileIssue('Elsewhere', 'acme/api')
    const parked = fileIssue('Parked')
    const done = fileIssue('Done')
    const dropped = fileIssue('Dropped')
    store.setIssueStatus(parked.id, 'ready', 'hold')
    store.setIssueStatus(done.id, 'ready', 'done')
    store.setIssueStatus(dropped.id, 'ready', 'wontfix')
    expect(store.listOpenIssues('Acme/Web').map(({ id }) => id)).toEqual([
      open.id,
      parked.id,
    ])
  })

  it('marks an issue a duplicate of another, as a compare-and-set', () => {
    const survivor = fileIssue('Survivor')
    const copy = fileIssue('Copy')
    store.setIssueStatus(copy.id, 'ready', 'in-progress')
    expect(store.markIssueDuplicate(copy.id, 'ready', survivor.id)).toBe(false)
    expect(store.getIssue(copy.id)).toMatchObject({
      status: 'in-progress',
      duplicateOf: null,
    })
    expect(store.markIssueDuplicate(copy.id, 'in-progress', survivor.id)).toBe(
      true,
    )
    expect(store.getIssue(copy.id)).toMatchObject({
      status: 'duplicate',
      duplicateOf: survivor.id,
    })
  })

  it('lists every issue in a status, in any repo', () => {
    store.addRepo({ repo: 'acme/api' })
    const web = fileIssue('Web')
    const api = fileIssue('Api', 'acme/api')
    fileIssue('Still ready')
    store.setRepoState('acme/api', 'disabled', 'No write access')
    for (const { id } of [web, api]) {
      store.setIssueStatus(id, 'ready', 'in-progress')
    }
    expect(store.listIssuesInStatus('in-progress').map(({ id }) => id)).toEqual(
      [web.id, api.id],
    )
  })

  it('records the PR number', () => {
    const { id } = fileIssue('Fix the header')
    store.setIssuePr(id, 17)
    expect(store.getIssue(id)?.prNumber).toBe(17)
    expect(() => store.setIssuePr(9, 17)).toThrow(/LOC-9 does not exist/)
  })

  it('finds the issue a PR was opened for, in that repo only', () => {
    store.addRepo({ repo: 'acme/api' })
    const web = fileIssue('In web')
    const api = fileIssue('In api', 'acme/api')
    store.setIssuePr(web.id, 17)
    store.setIssuePr(api.id, 17)
    expect(store.findIssueByPr('Acme/Web', 17)?.id).toBe(web.id)
    expect(store.findIssueByPr('acme/api', 17)?.id).toBe(api.id)
    expect(store.findIssueByPr('acme/web', 18)).toBeUndefined()
  })

  it('lists the issues of a repo whose PR decides their status', () => {
    store.addRepo({ repo: 'acme/api' })
    const onTrack = (['in-review', 'human-review', 'blocked'] as const).map(
      (status) => {
        const issue = fileIssue(status)
        store.setIssueStatus(issue.id, 'ready', status)
        store.setIssuePr(issue.id, issue.id)
        return issue.id
      },
    )
    const noPr = fileIssue('Blocked before a PR')
    store.setIssueStatus(noPr.id, 'ready', 'blocked')
    const held = fileIssue('Held')
    store.setIssueStatus(held.id, 'ready', 'hold')
    store.setIssuePr(held.id, 40)
    const other = fileIssue('Elsewhere', 'acme/api')
    store.setIssueStatus(other.id, 'ready', 'in-review')
    store.setIssuePr(other.id, 41)
    expect(store.listPrTrackIssues('Acme/Web').map(({ id }) => id)).toEqual(
      onTrack,
    )
  })

  it('appends activity and lists it in order, filtered by kind', () => {
    const { id } = fileIssue('Fix the header')
    const other = fileIssue('Something else')
    store.startJob({
      id: 'job-1',
      repo: 'acme/web',
      kind: 'explore',
      items: [],
    })
    store.appendActivity({
      issueId: id,
      jobId: 'job-1',
      kind: 'finding',
      body: 'The header is sticky.',
    })
    store.appendActivity({
      issueId: id,
      jobId: null,
      kind: 'status',
      body: 'Building.',
    })
    store.appendActivity({
      issueId: other.id,
      jobId: null,
      kind: 'finding',
      body: 'Not this one.',
    })
    store.appendActivity({
      issueId: id,
      jobId: 'job-1',
      kind: 'finding',
      body: 'It overlaps the nav.',
    })
    const all = store.listActivity(id)
    expect(all.map(({ kind, body }) => [kind, body])).toEqual([
      ['finding', 'The header is sticky.'],
      ['status', 'Building.'],
      ['finding', 'It overlaps the nav.'],
    ])
    expect(all[0]).toMatchObject({ issueId: id, jobId: 'job-1' })
    expect(all[1].jobId).toBeNull()
    expect(
      store.listActivity(id, { kinds: ['finding'] }).map(({ body }) => body),
    ).toEqual(['The header is sticky.', 'It overlaps the nav.'])
  })

  it('creates spec children that keep their parent, position and dependencies', () => {
    const spec = fileIssue('The spec')
    store.setIssueStatus(spec.id, 'ready', 'spec')
    const children = store.createSpecChildren(spec.id, [
      {
        title: 'Schema',
        description: 'Add tables.',
        position: 1,
        dependsOn: [],
      },
      {
        title: 'UI',
        description: 'Add the board.',
        position: 3,
        dependsOn: [1, 2],
      },
      { title: 'API', description: 'Add routes.', position: 2, dependsOn: [1] },
    ])
    expect(children.map(({ title }) => title)).toEqual(['Schema', 'UI', 'API'])
    expect(children[1]).toMatchObject({
      repo: 'acme/web',
      status: 'queued',
      parentId: spec.id,
      position: 3,
      dependsOn: [1, 2],
    })
    expect(
      store
        .listSpecChildren(spec.id)
        .map(({ title, position, dependsOn }) => [title, position, dependsOn]),
    ).toEqual([
      ['Schema', 1, []],
      ['API', 2, [1]],
      ['UI', 3, [1, 2]],
    ])
    expect(store.listSpecChildren(children[0].id)).toEqual([])
  })

  it('fails to create children for a spec that does not exist', () => {
    expect(() =>
      store.createSpecChildren(9, [
        { title: 'Schema', description: '', position: 1, dependsOn: [] },
      ]),
    ).toThrow(/LOC-9 does not exist/)
  })

  const titles = (issues: readonly { readonly title: string }[]) =>
    issues.map(({ title }) => title)

  it('sorts statuses into the board’s columns', () => {
    const moves: [string, IssueStatus][] = [
      ['hold', 'hold'],
      ['explore', 'explore'],
      ['ready', 'ready'],
      ['spec', 'spec'],
      ['queued', 'queued'],
      ['in-progress', 'in-progress'],
      ['in-review', 'in-review'],
      ['human-review', 'human-review'],
      ['blocked', 'blocked'],
      ['needs-human', 'needs-human'],
      ['done', 'done'],
      ['wontfix', 'wontfix'],
      ['duplicate', 'duplicate'],
    ]
    for (const [title, status] of moves) {
      const { id } = fileIssue(title)
      if (status !== 'ready') store.setIssueStatus(id, 'ready', status)
    }
    const board = store.board()
    expect(titles(board.queue)).toEqual([
      'hold',
      'explore',
      'ready',
      'spec',
      'queued',
    ])
    expect(titles(board['in-progress'])).toEqual(['in-progress'])
    expect(titles(board['agent-review'])).toEqual(['in-review'])
    // Failures first, then decisions, then PRs to review.
    expect(titles(board['needs-human'])).toEqual([
      'blocked',
      'needs-human',
      'human-review',
    ])
    // Done is newest first.
    expect(titles(board.done)).toEqual(['duplicate', 'wontfix', 'done'])
  })

  it('keeps Needs human oldest first within each kind', () => {
    for (const [title, status] of [
      ['Old PR', 'human-review'],
      ['Old failure', 'blocked'],
      ['New PR', 'human-review'],
      ['New failure', 'blocked'],
    ] as const) {
      store.setIssueStatus(fileIssue(title).id, 'ready', status)
    }
    expect(titles(store.board()['needs-human'])).toEqual([
      'Old failure',
      'New failure',
      'Old PR',
      'New PR',
    ])
  })

  it('filters the board by repo', () => {
    store.addRepo({ repo: 'acme/api' })
    fileIssue('Web')
    fileIssue('API', 'acme/api')
    expect(titles(store.board({ repo: 'ACME/API' }).queue)).toEqual(['API'])
    expect(titles(store.board().queue)).toEqual(['Web', 'API'])
  })

  it('limits Done to the last 7 days unless asked for everything', () => {
    const old = fileIssue('Old')
    store.setIssueStatus(old.id, 'ready', 'done')
    clock += 8 * 24 * 60 * 60 * 1000
    const recent = fileIssue('Recent')
    store.setIssueStatus(recent.id, 'ready', 'wontfix')
    const stale = fileIssue('Stale but queued')
    expect(titles(store.board().done)).toEqual(['Recent'])
    expect(titles(store.board({ allDone: true }).done)).toEqual([
      'Recent',
      'Old',
    ])
    expect(titles(store.board().queue)).toEqual([stale.title])
  })

  it('keeps an old finished issue out of Done when it is edited', () => {
    const old = fileIssue('Old')
    store.setIssueStatus(old.id, 'ready', 'done')
    clock += 8 * 24 * 60 * 60 * 1000
    store.editIssue(old.id, { title: 'Old, renamed' })
    expect(titles(store.board().done)).toEqual([])
  })

  it('parses an issue id from LOC-42 or 42', () => {
    expect(parseIssueId('LOC-42')).toBe(42)
    expect(parseIssueId('loc-42')).toBe(42)
    expect(parseIssueId('42')).toBe(42)
    expect(parseIssueId(' 42 ')).toBe(42)
    for (const bad of ['', 'LOC-', 'LOC-0', '0', '-3', '4.2', 'PR-42', '#42']) {
      expect(parseIssueId(bad), bad).toBeUndefined()
    }
    expect(formatIssueId(42)).toBe('LOC-42')
  })
})
