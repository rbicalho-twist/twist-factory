import * as fs from 'node:fs'
import * as path from 'node:path'

import type { PackageJson } from './repo-config'
import type { Settings } from './settings'
import { run, type Log } from './shell'

// The factory keeps one clone of each repo in its home and works only from
// that. Your own checkouts are never touched. Jobs get worktrees of the
// clone, detached at a commit fetched from origin, so the clone never holds a
// branch of the factory's either.

export type Clone = {
  readonly repo: string
  readonly dir: string
  readonly defaultBranch: string
  /** Shared by every worktree of the clone. */
  readonly excludeFile: string
}

const GIT_TIMEOUT_MS = 10 * 60_000

export const cloneDir = (settings: Settings, repo: string): string =>
  path.join(settings.home, 'clones', ...repo.toLowerCase().split('/'))

const git = async (dir: string, args: string[], log?: Log) =>
  (
    await run('git', args, { cwd: dir, log, timeoutMs: GIT_TIMEOUT_MS })
  ).stdout.trim()

const defaultBranchOf = async (dir: string): Promise<string> => {
  const head = () =>
    git(dir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  const ref = await head().catch(async () => {
    await git(dir, ['remote', 'set-head', 'origin', '--auto'])
    return head()
  })
  return ref.replace(/^origin\//u, '')
}

/** Clones the repo on first use, then fetches. Returns the clone, ready for worktrees. */
export const ensureClone = async (
  settings: Settings,
  repo: string,
  log?: Log,
): Promise<Clone> => {
  const dir = cloneDir(settings, repo)
  if (!fs.existsSync(path.join(dir, '.git'))) {
    log?.line(`Cloning ${repo} into ${dir}`)
    fs.mkdirSync(path.dirname(dir), { recursive: true })
    fs.rmSync(dir, { recursive: true, force: true })
    // No checkout: the clone only feeds worktrees.
    await run('gh', ['repo', 'clone', repo, dir, '--', '--no-checkout'], {
      log,
      timeoutMs: GIT_TIMEOUT_MS,
    })
    // Fetch and push with your gh login, whatever your global git config says.
    await git(dir, [
      'config',
      '--local',
      'credential.https://github.com.helper',
      '',
    ])
    await git(dir, [
      'config',
      '--local',
      '--add',
      'credential.https://github.com.helper',
      '!gh auth git-credential',
    ])
  }
  await git(dir, ['fetch', '--prune', 'origin'], log)
  return {
    repo,
    dir,
    defaultBranch: await defaultBranchOf(dir),
    excludeFile: path.join(dir, '.git', 'info', 'exclude'),
  }
}

/** The repo's package.json on its default branch, as fetched. Null when it has none. */
export const readDefaultPackageJson = async (
  clone: Clone,
): Promise<PackageJson | null> => {
  try {
    const raw = await git(clone.dir, [
      'show',
      `origin/${clone.defaultBranch}:package.json`,
    ])
    return JSON.parse(raw) as PackageJson
  } catch {
    return null
  }
}

/** Fetches extra refs, such as a pull request's head, into the clone. */
export const fetchRefs = async (
  clone: Clone,
  refs: readonly string[],
  log?: Log,
): Promise<void> => {
  if (refs.length > 0) await git(clone.dir, ['fetch', 'origin', ...refs], log)
}
