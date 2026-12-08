import { spawn } from 'node:child_process'
import * as fs from 'node:fs'

import { createGh, errorText } from './gh'
import { implementIssue } from './jobs/implement'
import { ensureLabels } from './labels'
import { acquireLock } from './lock'
import { checkMachine, checkWriteAccess, refreshRepoAccess } from './preflight'
import { repoCommand, UsageError } from './registry'
import { loadSettings } from './settings'
import { killAll, say, setFactoryLog } from './shell'
import { openStore, type Store } from './store/store'
import { pruneOldWorktrees } from './workspace'

// The factory's command line.
//
//   npm run factory -- repo add|remove|list|pause|resume|set …
//   npm run factory -- run <owner/name> implement <issue>

const USAGE = `Usage:
  factory run <owner/name> implement <issue>   run one job now, then exit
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

/** What every job needs before it starts: the machine, the lock, repo access, labels. */
const startUp = async (store: Store): Promise<void> => {
  const problems = await checkMachine(settings)
  if (problems.length > 0) fail(`Cannot start:\n- ${problems.join('\n- ')}`)
  try {
    acquireLock(settings.home)
  } catch (error) {
    fail(errorText(error))
  }
  for (const change of await refreshRepoAccess(store)) say(change)
  for (const entry of store.listRepos()) {
    if (entry.state !== 'active') continue
    try {
      const created = await ensureLabels(createGh(entry.repo))
      if (created.length > 0) {
        say(`Created labels in ${entry.repo}: ${created.join(', ')}`)
      }
    } catch (error) {
      say(`Could not check the labels in ${entry.repo}: ${errorText(error)}`)
    }
  }
  await pruneOldWorktrees(settings)
}

const runCommand = async (store: Store, args: string[]): Promise<void> => {
  const [repoName, kind, raw, ...extra] = args
  if (!repoName || kind !== 'implement' || extra.length > 0) {
    if (['review', 'explore', 'spec'].includes(kind ?? '')) {
      fail(`\`factory run … ${kind}\` is not built yet. Only implement is.`)
    }
    fail(USAGE)
  }
  const issue = positiveNumber(raw)
  // Until the job starts, Ctrl-C just quits: a `gh` killed mid-check would
  // otherwise read as lost access and disable a healthy repo.
  await startUp(store)
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  const entry = store.getRepo(repoName)
  if (!entry) {
    fail(`${repoName} is not registered. Run: factory repo add ${repoName}`)
  } else if (entry.state === 'paused') {
    fail(`${entry.repo} is paused. Run: factory repo resume ${entry.repo}`)
  } else if (entry.state === 'disabled') {
    fail(
      `${entry.repo} is disabled: ${entry.disabledReason ?? 'unknown reason'}`,
    )
  }
  const repo = store.getRepo(repoName)!
  // Keep the Mac awake while the job runs.
  const awake = spawn('caffeinate', ['-i', '-w', String(process.pid)], {
    stdio: 'ignore',
  })
  awake.on('error', () => undefined)
  try {
    const succeeded = await implementIssue(
      {
        settings,
        store,
        repo,
        gh: createGh(repo.repo),
        stopping: () => stopping,
      },
      issue,
    )
    process.exitCode = succeeded ? 0 : 1
  } finally {
    awake.kill()
  }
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
    fail(
      `${USAGE}\n\nWatching the labels (plain \`factory\`) is not built yet.`,
    )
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
