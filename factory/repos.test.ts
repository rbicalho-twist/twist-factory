import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { Access } from './preflight'
import { addRepo, recheckAccess, removeBlocker, removeRepo } from './repos'
import { openStore, type Store } from './store/store'

let dir: string
let store: Store
let access: Record<string, Access>

const deps = () => ({
  store,
  checkWriteAccess: async (name: string): Promise<Access> =>
    access[name.toLowerCase()] ?? { ok: false, reason: 'not found' },
})

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-repos-'))
  store = openStore(path.join(dir, 'factory.db'))
  access = { 'acme/web': { ok: true, repo: 'Acme/Web' } }
})

afterEach(() => {
  store.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('addRepo', () => {
  it('registers a repo you can write to, active, under GitHub’s spelling', async () => {
    const added = await addRepo(deps(), 'acme/web')
    expect(added).toMatchObject({ repo: 'Acme/Web', state: 'active' })
    expect(store.getRepo('acme/web')?.repo).toBe('Acme/Web')
  })

  it('refuses a name that is not owner/name', async () => {
    await expect(addRepo(deps(), 'web')).rejects.toThrow(
      'web is not owner/name.',
    )
    await expect(addRepo(deps(), 'acme/web/x')).rejects.toThrow(
      'acme/web/x is not owner/name.',
    )
  })

  it('refuses a repo already registered, in any case', async () => {
    await addRepo(deps(), 'acme/web')
    await expect(addRepo(deps(), 'ACME/WEB')).rejects.toThrow(
      'Acme/Web is already registered.',
    )
  })

  it('refuses a repo your gh login cannot write to', async () => {
    access['acme/ro'] = { ok: false, reason: 'permission: READ' }
    await expect(addRepo(deps(), 'acme/ro')).rejects.toThrow(
      'Cannot add acme/ro: permission: READ',
    )
    expect(store.getRepo('acme/ro')).toBeUndefined()
  })
})

describe('removeRepo', () => {
  beforeEach(() => {
    store.addRepo({ repo: 'Acme/Web' })
  })

  it('removes a repo with no open work, in any case', () => {
    expect(removeBlocker(store, 'acme/web')).toBeNull()
    removeRepo(store, 'acme/web')
    expect(store.listRepos()).toEqual([])
  })

  it('is blocked by an issue not yet finished, even one on hold', () => {
    const issue = store.createIssue({
      repo: 'Acme/Web',
      title: 'A',
      description: '',
    })
    store.setIssueStatus(issue.id, 'ready', 'hold')
    expect(removeBlocker(store, 'acme/web')).toBe(
      'Acme/Web still has 1 open issue.',
    )
    expect(() => removeRepo(store, 'acme/web')).toThrow('1 open issue')
    expect(store.getRepo('acme/web')).toBeDefined()
  })

  it('is not blocked by finished issues', () => {
    const done = store.createIssue({
      repo: 'Acme/Web',
      title: 'A',
      description: '',
    })
    const dropped = store.createIssue({
      repo: 'Acme/Web',
      title: 'B',
      description: '',
    })
    store.setIssueStatus(done.id, 'ready', 'done')
    store.setIssueStatus(dropped.id, 'ready', 'wontfix')
    expect(removeBlocker(store, 'acme/web')).toBeNull()
  })

  it('is blocked by a running job and a command the daemon has not taken', () => {
    store.startJob({ id: 'j1', repo: 'Acme/Web', kind: 'explore', items: [] })
    store.enqueueCommand({ kind: 'run-job', repo: 'acme/web', payload: {} })
    store.enqueueCommand({ kind: 'run-job', repo: 'acme/web', payload: {} })
    expect(removeBlocker(store, 'acme/web')).toBe(
      'Acme/Web still has 1 running job and 2 queued commands.',
    )
  })

  it('is not blocked by another repo’s work', () => {
    store.addRepo({ repo: 'acme/api' })
    store.createIssue({ repo: 'acme/api', title: 'A', description: '' })
    store.startJob({ id: 'j1', repo: 'acme/api', kind: 'explore', items: [] })
    expect(removeBlocker(store, 'acme/web')).toBeNull()
  })

  it('fails on a repo that is not registered', () => {
    expect(() => removeRepo(store, 'acme/none')).toThrow(
      'acme/none is not registered.',
    )
  })
})

describe('recheckAccess', () => {
  beforeEach(() => {
    store.addRepo({ repo: 'Acme/Web' })
    store.setRepoState('Acme/Web', 'disabled', 'permission: READ')
  })

  it('makes a disabled repo active once write access is back', async () => {
    const entry = await recheckAccess(deps(), 'acme/web')
    expect(entry).toMatchObject({ state: 'active', disabledReason: null })
  })

  it('keeps it disabled, with the new reason, while access is still missing', async () => {
    access['acme/web'] = { ok: false, reason: 'gh cannot see acme/web' }
    const entry = await recheckAccess(deps(), 'acme/web')
    expect(entry).toMatchObject({
      state: 'disabled',
      disabledReason: 'gh cannot see acme/web',
    })
  })

  it('leaves a repo that is not disabled alone', async () => {
    store.setRepoState('Acme/Web', 'paused')
    await expect(recheckAccess(deps(), 'acme/web')).rejects.toThrow(
      'Acme/Web is not disabled (paused).',
    )
    expect(store.getRepo('acme/web')?.state).toBe('paused')
  })
})
