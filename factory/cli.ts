import * as fs from 'node:fs'

import {
  ensureRepoLabels,
  note,
  runJob,
  sweepRepos,
  watch,
  type DaemonDeps,
} from './daemon'
import { errorText } from './gh'
import { acquireLock } from './lock'
import { checkMachine, checkWriteAccess, refreshRepoAccess } from './preflight'
import { repoCommand, UsageError } from './registry'
import type { Job } from './select'
import { loadSettings } from './settings'
import { killAll, say, setFactoryLog } from './shell'
import { openStore, type Store } from './store/store'
import { pruneOldWorktrees } from './workspace'

// The factory's command line.
//
//   npm run factory                                    watch the labels until Ctrl-C
//   npm run factory -- run <owner/name> review <pr>
//   npm run factory -- run <owner/name> implement <issue>
//   npm run factory -- repo add|remove|list|pause|resume|set …

const USAGE = `Usage:
  factory                                      watch every active repo's labels until Ctrl-C
  factory run <owner/name> review <pr>         run one job now, then exit
  factory run <owner/name> implement <issue>
  factory repo …                               manage the registry (factory repo --help)`

const fail = (text: string): never => {
  console.error(text)
  process.exit(1)
}

const settings = loadSettings()
fs.mkdirSync(settings.home, { recursive: true })
setFactoryLog(settings.logFile)

const withStore = async (
  body: (store: Store) => Promise<void>,
): Promise<void> => {
  const store = openStore(settings.dbFile)
  try {
    await body(store)
  } finally {
    store.close()
  }
}

let stopping = false
const onSignal = () => {
  if (stopping) process.exit(130)
  stopping = true
  say(
    'Stopping: killing the running job, then cleaning up. Press Ctrl-C again to quit at once.',
  )
  killAll()
}

const positiveNumber = (raw: string | undefined): number => {
  const parsed = Number.parseInt(raw ?? '', 10)
  return Number.isFinite(parsed) && parsed > 0 && String(parsed) === raw
    ? parsed
    : fail(USAGE)
}

/**
 * What every job needs before it starts: the machine, the lock, repo access,
 * labels, and no stale items. Returns the repos whose labels now exist, so
 * the daemon only sets up the ones registered later.
 */
const startUp = async (store: Store): Promise<Set<string>> => {
  const problems = await checkMachine(settings)
  if (problems.length > 0) fail(`Cannot start:\n- ${problems.join('\n- ')}`)
  try {
    acquireLock(settings.home)
  } catch (error) {
    fail(errorText(error))
  }
  for (const change of await refreshRepoAccess(store)) note(store, change)
  const prepared = new Set<string>()
  await ensureRepoLabels(store, prepared)
  await sweepRepos(store)
  await pruneOldWorktrees(settings)
  return prepared
}

const listenForStop = (): void => {
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
}

const daemonDeps = (store: Store): DaemonDeps => ({
  settings,
  store,
  stopping: () => stopping,
})

const parseJob = (args: string[]): Job => {
  const [repo, kind, raw, ...extra] = args
  if (!repo || extra.length > 0) return fail(USAGE)
  if (kind === 'review' || kind === 'implement') {
    return { kind, repo, number: positiveNumber(raw) }
  }
  if (kind === 'explore' || kind === 'spec') {
    return fail(`\`factory run … ${kind}\` is not built yet.`)
  }
  return fail(USAGE)
}

const runCommand = async (store: Store, args: string[]): Promise<void> => {
  const job = parseJob(args)
  // Until the job starts, Ctrl-C just quits: a `gh` killed mid-check would
  // otherwise read as lost access and disable a healthy repo.
  await startUp(store)
  listenForStop()
  const repo = store.getRepo(job.repo)
  if (!repo) {
    return fail(
      `${job.repo} is not registered. Run: factory repo add ${job.repo}`,
    )
  } else if (repo.state === 'paused') {
    fail(`${repo.repo} is paused. Run: factory repo resume ${repo.repo}`)
  } else if (repo.state === 'disabled') {
    fail(`${repo.repo} is disabled: ${repo.disabledReason ?? 'unknown reason'}`)
  }
  const succeeded = await runJob(daemonDeps(store), repo, {
    ...job,
    repo: repo.repo,
  })
  process.exitCode = succeeded ? 0 : 1
}

const watchCommand = async (store: Store): Promise<void> => {
  const prepared = await startUp(store)
  listenForStop()
  await watch(daemonDeps(store), prepared)
}

const main = async (): Promise<void> => {
  const [command, ...rest] = process.argv.slice(2)
  if (command === 'repo') {
    await withStore((store) =>
      repoCommand(
        { store, checkWriteAccess, print: (text) => console.log(text) },
        rest,
      ),
    )
  } else if (command === 'run') {
    await withStore((store) => runCommand(store, rest))
    say(stopping ? 'Stopped.' : 'Done.')
  } else if (command === undefined) {
    await withStore(watchCommand)
    say('Stopped.')
  } else {
    fail(USAGE)
  }
}

try {
  await main()
} catch (error) {
  fail(
    error instanceof UsageError ? error.message : `Error: ${errorText(error)}`,
  )
}
process.exit()
