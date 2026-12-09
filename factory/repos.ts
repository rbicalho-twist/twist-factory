import type { Access } from './preflight'
import type { RepoRecord, Store } from './store/store'

// The registry's rules, shared by `factory repo …` and the dashboard's
// settings page, so the two cannot drift apart. The store holds the rows;
// this module decides which changes are allowed.

export const REPO_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u

export type RepoDeps = {
  readonly store: Store
  readonly checkWriteAccess: (repo: string) => Promise<Access>
}

/**
 * Registers a repo your gh login can write to, active, under GitHub's
 * spelling of its name. The daemon picks it up on its next poll.
 */
export const addRepo = async (
  { store, checkWriteAccess }: RepoDeps,
  name: string,
): Promise<RepoRecord> => {
  if (!REPO_NAME.test(name)) {
    throw new Error(`${name} is not owner/name.`)
  }
  const existing = store.getRepo(name)
  if (existing) throw new Error(`${existing.repo} is already registered.`)
  const access = await checkWriteAccess(name)
  if (!access.ok) throw new Error(`Cannot add ${name}: ${access.reason}`)
  return store.addRepo({ repo: access.repo })
}

const counted = (count: number, noun: string): string | null =>
  count === 0 ? null : `${count} ${noun}${count === 1 ? '' : 's'}`

const sameRepo = (a: string, b: string): boolean =>
  a.toLowerCase() === b.toLowerCase()

/**
 * Why the repo can't be removed yet, or null when it can. Removing a repo
 * with work on it would orphan its issues on the board and leave its job
 * running for a repo the factory no longer knows. Pause it to stop new work.
 */
export const removeBlocker = (store: Store, repo: string): string | null => {
  const entry = store.getRepo(repo)
  if (!entry) return `${repo} is not registered.`
  const parts = [
    counted(store.listOpenIssues(entry.repo).length, 'open issue'),
    // Jobs are only ever stored `running`; work still waiting to start is a
    // pending command, counted below.
    counted(
      store.runningJobs().filter((job) => sameRepo(job.repo, entry.repo))
        .length,
      'running job',
    ),
    counted(
      store
        .pendingCommands()
        .filter((command) => sameRepo(command.repo, entry.repo)).length,
      'queued command',
    ),
  ].filter((part) => part !== null)
  if (parts.length === 0) return null
  const list =
    parts.length === 1
      ? parts[0]
      : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
  return `${entry.repo} still has ${list}.`
}

/** Unregisters the repo. Its clone stays in the factory home. */
export const removeRepo = (store: Store, repo: string): void => {
  const blocker = removeBlocker(store, repo)
  if (blocker !== null) throw new Error(blocker)
  store.removeRepo(repo)
}

/** The repo's record, or throws when it is not registered. */
export const registered = (store: Store, repo: string): RepoRecord => {
  const entry = store.getRepo(repo)
  if (!entry) throw new Error(`${repo} is not registered.`)
  return entry
}

/**
 * Checks a disabled repo's write access again, as daemon startup does: back
 * to active if it passes, otherwise disabled with the latest reason.
 */
export const recheckAccess = async (
  { store, checkWriteAccess }: RepoDeps,
  repo: string,
): Promise<RepoRecord> => {
  const entry = registered(store, repo)
  if (entry.state !== 'disabled') {
    throw new Error(`${entry.repo} is not disabled (${entry.state}).`)
  }
  const access = await checkWriteAccess(entry.repo)
  if (access.ok) store.setRepoState(entry.repo, 'active')
  else store.setRepoState(entry.repo, 'disabled', access.reason)
  return registered(store, entry.repo)
}

/** Stops the daemon starting new work in the repo. Running work finishes. */
export const pauseRepo = (store: Store, repo: string): RepoRecord => {
  const entry = registered(store, repo)
  if (entry.state === 'paused')
    throw new Error(`${entry.repo} is already paused.`)
  store.setRepoState(entry.repo, 'paused')
  return registered(store, entry.repo)
}

/** A paused repo comes back active; the next startup checks it can still be written to. */
export const resumeRepo = (store: Store, repo: string): RepoRecord => {
  const entry = registered(store, repo)
  if (entry.state !== 'paused') {
    throw new Error(`${entry.repo} is not paused (${entry.state}).`)
  }
  store.setRepoState(entry.repo, 'active')
  return registered(store, entry.repo)
}
