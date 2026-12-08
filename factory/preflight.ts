import * as fs from 'node:fs'
import * as path from 'node:path'

import { errorText } from './gh'
import type { Settings } from './settings'
import { run, succeeds } from './shell'
import type { Store } from './store/store'

// Checked once at startup. The factory never installs anything globally
// behind your back: it says what is missing and how to get it, and refuses
// to start. A repo it cannot write to is disabled on its own; the others keep
// working.

export const MIN_NODE_MAJOR = 24

const WRITE_PERMISSIONS = new Set(['ADMIN', 'MAINTAIN', 'WRITE'])

const CHECK_TIMEOUT_MS = 60_000

/** The fix-it line for a Node too old to run the factory, or null. */
export const nodeProblem = (version: string): string | null => {
  const major = Number.parseInt(version.replace(/^v/u, '').split('.')[0], 10)
  return Number.isFinite(major) && major >= MIN_NODE_MAJOR
    ? null
    : `Node ${version} is too old. Install Node ${MIN_NODE_MAJOR} or later (nvm install ${MIN_NODE_MAJOR}).`
}

/** Everything that must be on this machine. Each problem comes with its fix. */
export const checkMachine = async (settings: Settings): Promise<string[]> => {
  const problems: string[] = []
  const node = nodeProblem(process.versions.node)
  if (node) problems.push(node)
  if (
    !(await succeeds('claude', ['--version'], { timeoutMs: CHECK_TIMEOUT_MS }))
  ) {
    problems.push(
      'Claude Code is not on your PATH. Install it (npm install -g @anthropic-ai/claude-code), then run `claude` once to log in.',
    )
  }
  if (
    !(await succeeds('agent-browser', ['--version'], {
      timeoutMs: CHECK_TIMEOUT_MS,
    }))
  ) {
    problems.push(
      'agent-browser is not on your PATH. Run: npm install -g agent-browser && agent-browser install',
    )
  }
  if (
    !(await succeeds('gh', ['auth', 'status'], { timeoutMs: CHECK_TIMEOUT_MS }))
  ) {
    problems.push('gh is not logged in. Run: gh auth login')
  }
  if (!fs.existsSync(path.join(settings.root, 'node_modules', '.bin', 'tsx'))) {
    problems.push(
      `The factory's own dependencies are missing. Run: npm ci --prefix ${settings.root}`,
    )
  }
  return problems
}

export type Access =
  | { readonly ok: true; readonly repo: string }
  | { readonly ok: false; readonly reason: string }

/** Whether your gh login can write to the repo. `repo` is GitHub's spelling of its name. */
export const checkWriteAccess = async (repo: string): Promise<Access> => {
  let viewed: { nameWithOwner: string; viewerPermission: string | null }
  try {
    const { stdout } = await run(
      'gh',
      ['repo', 'view', repo, '--json', 'nameWithOwner,viewerPermission'],
      { timeoutMs: CHECK_TIMEOUT_MS },
    )
    viewed = JSON.parse(stdout) as typeof viewed
  } catch (error) {
    return {
      ok: false,
      reason: `gh cannot see ${repo}: ${errorText(error).split('\n')[0]}`,
    }
  }
  const permission = viewed.viewerPermission ?? 'NONE'
  if (!WRITE_PERMISSIONS.has(permission)) {
    return {
      ok: false,
      reason: `Your gh login cannot write to ${viewed.nameWithOwner} (permission: ${permission}).`,
    }
  }
  return { ok: true, repo: viewed.nameWithOwner }
}

/**
 * Checks write access to every repo that is not paused. One the factory
 * cannot write to is disabled with the reason; one it disabled before and
 * can now write to is made active again. Returns a line per change.
 */
export const refreshRepoAccess = async (store: Store): Promise<string[]> => {
  const changes: string[] = []
  for (const entry of store.listRepos()) {
    if (entry.state === 'paused') continue
    const access = await checkWriteAccess(entry.repo)
    if (!access.ok && entry.state === 'active') {
      store.setRepoState(entry.repo, 'disabled', access.reason)
      changes.push(`Disabled ${entry.repo}: ${access.reason}`)
    } else if (!access.ok && entry.disabledReason !== access.reason) {
      store.setRepoState(entry.repo, 'disabled', access.reason)
    } else if (access.ok && entry.state === 'disabled') {
      store.setRepoState(entry.repo, 'active')
      changes.push(`Re-enabled ${entry.repo}: write access is back.`)
    }
  }
  return changes
}
