import { parseArgs } from 'node:util'

import type { Access } from './preflight'
import type { RepoPatch, RepoRecord, Store } from './store/store'

// `factory repo …`: the registry of repos the factory works. Changes land in
// the store and the daemon reads them on its next poll. The clone is made
// the first time a job needs it.

export const REPO_USAGE = `Usage:
  factory repo add <owner/name> [options]   register a repo you can write to
  factory repo set <owner/name> [options]   change a repo's options ("" clears one)
  factory repo remove <owner/name>
  factory repo pause <owner/name>
  factory repo resume <owner/name>
  factory repo list

Options:
  --install <cmd>       default: npm ci --no-audit --no-fund
  --test <cmd>          default: npm test
  --build <cmd>         default: npm run build
  --dev-server <cmd>    default: npm run dev -- --port {{PORT}} (Vite: also --strictPort)
  --hook-check <cmd>    default: test "$(git config core.hooksPath)" = .husky/_
  --instructions <text> extra instructions for this repo's agents
  --model <id>          default: claude-opus-5-5`

const REPO_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u

export class UsageError extends Error {}

export type RegistryDeps = {
  readonly store: Store
  readonly checkWriteAccess: (repo: string) => Promise<Access>
  readonly print: (text: string) => void
}

const OPTIONS = {
  install: { type: 'string' },
  test: { type: 'string' },
  build: { type: 'string' },
  'dev-server': { type: 'string' },
  'hook-check': { type: 'string' },
  instructions: { type: 'string' },
  model: { type: 'string' },
} as const

/** An empty value clears the field. */
const blankToNull = (value: string | undefined): string | null | undefined =>
  value === undefined ? undefined : value.trim() === '' ? null : value

const parsePatch = (args: string[]): { repo: string; patch: RepoPatch } => {
  const { values, positionals } = parseArgs({
    args,
    options: OPTIONS,
    allowPositionals: true,
    strict: true,
  })
  const [repo, ...extra] = positionals
  if (!repo || extra.length > 0 || !REPO_NAME.test(repo)) {
    throw new UsageError(REPO_USAGE)
  }
  return {
    repo,
    patch: {
      overrides: {
        install: blankToNull(values.install),
        test: blankToNull(values.test),
        build: blankToNull(values.build),
        devServer: blankToNull(values['dev-server']),
        hookCheck: blankToNull(values['hook-check']),
      },
      extraInstructions: blankToNull(values.instructions),
      model: blankToNull(values.model),
    },
  }
}

const oneRepo = (args: string[]): string => {
  const [repo, ...extra] = args
  if (!repo || extra.length > 0 || !REPO_NAME.test(repo)) {
    throw new UsageError(REPO_USAGE)
  }
  return repo
}

const registered = (store: Store, repo: string): RepoRecord => {
  const entry = store.getRepo(repo)
  if (!entry) throw new Error(`${repo} is not registered.`)
  return entry
}

const describeRepo = (entry: RepoRecord): string => {
  const state =
    entry.state === 'disabled'
      ? `disabled: ${entry.disabledReason ?? 'no reason recorded'}`
      : entry.state
  const options = [
    ...Object.entries(entry.overrides).map(([key, value]) => `${key}=${value}`),
    entry.model ? `model=${entry.model}` : null,
    entry.extraInstructions ? 'extra instructions' : null,
  ].filter((option) => option !== null)
  const suffix = options.length > 0 ? `  (${options.join(', ')})` : ''
  return `${entry.repo}  ${state}${suffix}`
}

export const repoCommand = async (
  deps: RegistryDeps,
  args: string[],
): Promise<void> => {
  const [action, ...rest] = args
  const { store, print } = deps
  if (action === 'add') {
    const { repo, patch } = parsePatch(rest)
    if (store.getRepo(repo)) throw new Error(`${repo} is already registered.`)
    const access = await deps.checkWriteAccess(repo)
    if (!access.ok) throw new Error(`Cannot add ${repo}: ${access.reason}`)
    store.addRepo({ repo: access.repo })
    store.updateRepo(access.repo, patch)
    print(`Added ${describeRepo(registered(store, access.repo))}`)
  } else if (action === 'set') {
    const { repo, patch } = parsePatch(rest)
    registered(store, repo)
    store.updateRepo(repo, patch)
    print(`Updated ${describeRepo(registered(store, repo))}`)
  } else if (action === 'remove') {
    const repo = oneRepo(rest)
    if (!store.removeRepo(repo)) throw new Error(`${repo} is not registered.`)
    print(`Removed ${repo}. Its clone stays in the factory home.`)
  } else if (action === 'pause') {
    const repo = registered(store, oneRepo(rest)).repo
    store.setRepoState(repo, 'paused')
    print(`Paused ${repo}.`)
  } else if (action === 'resume') {
    const entry = registered(store, oneRepo(rest))
    // A paused repo comes back active; the next startup checks it can still be written to.
    if (entry.state !== 'paused') {
      print(`${entry.repo} is not paused (${entry.state}).`)
      return
    }
    store.setRepoState(entry.repo, 'active')
    print(`Resumed ${entry.repo}.`)
  } else if (action === 'list' && rest.length === 0) {
    const repos = store.listRepos()
    if (repos.length === 0)
      print('No repos registered. Add one: factory repo add <owner/name>')
    for (const entry of repos) print(describeRepo(entry))
  } else {
    throw new UsageError(REPO_USAGE)
  }
}
