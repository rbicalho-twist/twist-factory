import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { Access } from './preflight'
import { repoCommand, UsageError } from './registry'
import { openStore, type Store } from './store/store'

let dir: string
let store: Store
let printed: string[]
let access: Record<string, Access>

const repo = (...args: string[]) =>
  repoCommand(
    {
      store,
      checkWriteAccess: async (name) =>
        access[name.toLowerCase()] ?? { ok: false, reason: 'not found' },
      print: (text) => printed.push(text),
    },
    args,
  )

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-registry-'))
  store = openStore(path.join(dir, 'factory.db'))
  printed = []
  access = { 'acme/web': { ok: true, repo: 'Acme/Web' } }
})

afterEach(() => {
  store.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('factory repo', () => {
  it('adds a repo you can write to, under GitHub’s spelling of its name', async () => {
    await repo('add', 'acme/web')
    expect(store.getRepo('acme/web')).toMatchObject({
      repo: 'Acme/Web',
      state: 'active',
    })
  })

  it('rejects a repo your gh login cannot write to', async () => {
    access['acme/ro'] = { ok: false, reason: 'permission: READ' }
    await expect(repo('add', 'acme/ro')).rejects.toThrow(/permission: READ/)
    expect(store.getRepo('acme/ro')).toBeUndefined()
  })

  it('records overrides, instructions and model given on add', async () => {
    await repo(
      'add',
      'acme/web',
      '--test',
      'npm run test:ci',
      '--dev-server',
      'npm start -- -p {{PORT}}',
      '--instructions',
      'Use the design system.',
      '--model',
      'claude-sonnet-5-5',
    )
    expect(store.getRepo('acme/web')).toMatchObject({
      overrides: {
        test: 'npm run test:ci',
        devServer: 'npm start -- -p {{PORT}}',
      },
      extraInstructions: 'Use the design system.',
      model: 'claude-sonnet-5-5',
    })
  })

  it('changes and clears options with set', async () => {
    await repo('add', 'acme/web', '--test', 'a', '--build', 'b')
    await repo('set', 'acme/web', '--test', '', '--install', 'npm i')
    expect(store.getRepo('acme/web')?.overrides).toEqual({
      build: 'b',
      install: 'npm i',
    })
  })

  it('lists repos with their state and why one is disabled', async () => {
    await repo('add', 'acme/web')
    store.addRepo({ repo: 'acme/api' })
    store.setRepoState('acme/api', 'disabled', 'No write access')
    printed = []
    await repo('list')
    expect(printed).toEqual([
      'acme/api  disabled: No write access',
      'Acme/Web  active',
    ])
  })

  it('pauses, resumes and removes', async () => {
    await repo('add', 'acme/web')
    await repo('pause', 'acme/web')
    expect(store.getRepo('acme/web')?.state).toBe('paused')
    await repo('resume', 'acme/web')
    expect(store.getRepo('acme/web')?.state).toBe('active')
    await repo('remove', 'acme/web')
    expect(store.listRepos()).toEqual([])
  })

  it('refuses to remove a repo that still has open issues', async () => {
    await repo('add', 'acme/web')
    store.createIssue({ repo: 'Acme/Web', title: 'A', description: '' })
    await expect(repo('remove', 'acme/web')).rejects.toThrow(
      'Acme/Web still has 1 open issue.',
    )
    expect(store.getRepo('acme/web')).toBeDefined()
  })

  it('does not resume a disabled repo by hand', async () => {
    store.addRepo({ repo: 'acme/api' })
    store.setRepoState('acme/api', 'disabled', 'No write access')
    await repo('resume', 'acme/api')
    expect(store.getRepo('acme/api')?.state).toBe('disabled')
  })

  it('refuses names that are not owner/name', async () => {
    await expect(repo('add', 'web')).rejects.toBeInstanceOf(UsageError)
    await expect(repo('pause')).rejects.toBeInstanceOf(UsageError)
  })

  it('fails on a repo that is not registered', async () => {
    await expect(repo('pause', 'acme/none')).rejects.toThrow(/not registered/)
    await expect(repo('remove', 'acme/none')).rejects.toThrow(/not registered/)
  })
})
