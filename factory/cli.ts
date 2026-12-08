import * as fs from 'node:fs'

import { specProblem } from './commands'
import {
  ensureRepoLabels,
  note,
  runJob,
  sweepRepos,
  watch,
  type DaemonDeps,
} from './daemon'
import { errorText, ghText } from './gh'
import { LABEL } from './labels'
import { acquireLock } from './lock'
import { checkMachine, checkWriteAccess, refreshRepoAccess } from './preflight'
import { repoCommand, UsageError } from './registry'
import { batchNumbers, issueRefs, type Job } from './select'
import { serviceCommand } from './service'
import { loadSettings } from './settings'
import { killAll, say, setFactoryLog } from './shell'
import {
  implementProblem,
  openStore,
  parseIssueId,
  type Store,
} from './store/store'
import { pruneOldWorktrees } from './workspace'

// The factory's command line.
//
//   npm run factory                                    watch the labels and ready issues until Ctrl-C
//   npm run factory -- run <owner/name> review <pr>
//   npm run factory -- run <owner/name> implement <LOC-n|n>
//   npm run factory -- run <owner/name> explore
//   npm run factory -- run <owner/name> spec [<issue>]
//   npm run factory -- repo add|remove|list|pause|resume|set …
//   npm run factory -- service install|uninstall|status

const USAGE = `Usage:
  factory                                      watch every active repo's labels and ready
                                               issues until Ctrl-C
  factory run <owner/name> review <pr>         run one job now, then exit
  factory run <owner/name> implement <LOC-n>   build a ready local issue (LOC-42 or 42)
  factory run <owner/name> explore             explore every local issue set to explore
  factory run <owner/name> spec [<issue>]      move one spec on by a step (by default the
                                               first agent:implement-spec issue with work)
  factory repo …                               manage the registry (factory repo --help)
  factory service install|uninstall|status     run the daemon in the background with launchd`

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
  if (kind === 'review') {
    return { kind, repo, item: { pr: positiveNumber(raw) } }
  }
  if (kind === 'implement') {
    return {
      kind,
      repo,
      item: { issue: parseIssueId(raw ?? '') ?? fail(USAGE) },
    }
  }
  if (kind === 'explore') {
    // The job lists its batch itself.
    return raw === undefined ? { kind, repo, items: [] } : fail(USAGE)
  }
  if (kind === 'spec') {
    return {
      kind,
      repo,
      items: raw === undefined ? [] : [{ issue: positiveNumber(raw) }],
    }
  }
  return fail(USAGE)
}

/** Refuses a spec the daemon would not pick: decomposing any other issue would write tickets for it. */
const checkSpec = async (repo: string, spec: number): Promise<void> => {
  const { state, labels } = JSON.parse(
    await ghText(['issue', 'view', String(spec), '--json', 'state,labels'], {
      repo,
    }),
  ) as { state: string; labels: { name: string }[] }
  const names = labels.map(({ name }) => name)
  const problem = specProblem(
    repo,
    spec,
    state === 'OPEN' && names.includes(LABEL.implementSpec)
      ? { number: spec, labels: names }
      : undefined,
  )
  if (problem !== null) fail(problem)
}

/** The repo's specs a spec job would survey, as the daemon would pick them. */
const openSpecs = async (repo: string): Promise<number[]> => {
  const listed = JSON.parse(
    await ghText(
      [
        'issue',
        'list',
        '--state',
        'open',
        '--label',
        LABEL.implementSpec,
        '--limit',
        '1000',
        '--json',
        'number,labels',
      ],
      { repo },
    ),
  ) as { number: number; labels: { name: string }[] }[]
  return batchNumbers(
    'spec',
    listed.map(({ number, labels }) => ({
      number,
      labels: labels.map(({ name }) => name),
    })),
  )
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
  if (job.kind === 'implement') {
    const { issue } = job.item
    const problem = implementProblem(repo.repo, issue, store.getIssue(issue))
    if (problem !== null) fail(problem)
  }
  if (job.kind === 'spec' && job.items.length > 0) {
    await checkSpec(repo.repo, job.items[0].issue)
  }
  const resolved: Job =
    job.kind === 'spec' && job.items.length === 0
      ? {
          ...job,
          repo: repo.repo,
          items: issueRefs(await openSpecs(repo.repo)),
        }
      : { ...job, repo: repo.repo }
  const result = await runJob(daemonDeps(store), repo, resolved)
  if (result === 'nothing-to-do') say('Nothing to do.')
  process.exitCode = result === 'failed' ? 1 : 0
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
  } else if (command === 'service') {
    await serviceCommand({ settings, print: (text) => console.log(text) }, rest)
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
