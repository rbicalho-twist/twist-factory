import { spawn } from 'node:child_process'

import { triageCommands } from './commands'
import { createGh, errorText, ghText } from './gh'
import type { Deps, JobResult } from './jobs/context'
import { exploreIssues } from './jobs/explore'
import { implementIssue } from './jobs/implement'
import { reviewPullRequest } from './jobs/review'
import { advanceSpecs } from './jobs/spec'
import { ensureLabels } from './labels'
import { pollPrs, type PrMoveTo } from './pr-poll'
import {
  isBatchJob,
  itemNumber,
  jobKey,
  pickJob,
  type Job,
  type QueuedJob,
  type Selection,
} from './select'
import type { Settings } from './settings'
import { say, sleep } from './shell'
import {
  addStoreIssues,
  isIssueStillReady,
  isStillWanted,
  takeSnapshot,
  type Taken,
} from './snapshot'
import { formatIssueId } from './store/issues'
import type { EventLevel, RepoRecord, Store } from './store/store'
import { sweepStale, sweepStaleIssues } from './sweep'
import { pruneOldWorktrees } from './workspace'

// The daemon: poll the review label across every active repo, and the
// store for `ready`, `explore` and `spec` issues, run what they ask for,
// poll again. Each tick also checks the PRs of issues in review, human
// review or blocked on a review, and moves each where its PR says. It runs
// up to `concurrency` jobs at once (one by default); every job has its own
// worktree, port, run dir and process group, so more than one needs nothing
// else. After a job ends it polls at once, and idles only when there was
// nothing to do.
//
// The registry is read afresh every tick, so a repo added, paused or
// resumed with `factory repo` counts from the next one. Ticks that do
// something are recorded in the store as daemon events (no job id); quiet
// ones are not, or the store would fill with them.
//
// Each tick also reads the store's pending `run-job` commands (the
// dashboard's "run now"). They run ahead of the labels. Each is consumed when
// its job starts, so a job that takes the daemon down is not run again, and
// its result is recorded when the job ends. A command for a repo that is not
// registered, paused or disabled is consumed with the reason it was refused.

export type DaemonDeps = {
  readonly settings: Settings
  readonly store: Store
  /** True once Ctrl-C or SIGTERM arrived. */
  readonly stopping: () => boolean
}

/** Says it and records it as one of the daemon's own events. */
export const note = (
  store: Store,
  message: string,
  level: EventLevel = 'info',
): void => {
  say(message)
  store.recordEvent(null, level, message)
}

export const describeJob = (job: Job): string => {
  if (job.kind === 'implement') {
    return `${job.kind} ${job.repo} ${formatIssueId(job.item.issue)}`
  }
  if (!isBatchJob(job)) return `${job.kind} ${job.repo}#${itemNumber(job.item)}`
  const items = job.items.map((item) => formatIssueId(itemNumber(item)))
  return `${job.kind} ${job.repo} [${items.join(', ')}]`
}

const activeRepos = (store: Store): RepoRecord[] =>
  store.listRepos().filter(({ state }) => state === 'active')

/**
 * Creates any missing factory labels in each active repo not yet in
 * `prepared`, and adds it there. Run at startup and every tick, so a repo
 * registered while the daemon runs can take `agent:review` straight away.
 */
export const ensureRepoLabels = async (
  store: Store,
  prepared: Set<string>,
): Promise<void> => {
  for (const { repo } of activeRepos(store)) {
    if (prepared.has(repo.toLowerCase())) continue
    try {
      const created = await ensureLabels(createGh(repo))
      if (created.length > 0) {
        note(store, `Created labels in ${repo}: ${created.join(', ')}`)
      }
      prepared.add(repo.toLowerCase())
    } catch (error) {
      note(
        store,
        `Could not check the labels in ${repo}: ${errorText(error)}`,
        'warn',
      )
    }
  }
}

/**
 * At startup, before any job: whatever a dead daemon left in progress is
 * parked as blocked, on GitHub and in the store. Never retried on its own.
 */
export const sweepRepos = async (store: Store): Promise<void> => {
  const abandoned = store.abandonRunningJobs(
    'Stopped: the factory died while this job ran.',
  )
  for (const job of abandoned) {
    note(store, `Marked job ${job.id} blocked: the factory died while it ran.`)
  }
  for (const issue of sweepStaleIssues(store, abandoned)) {
    note(
      store,
      `Moved ${formatIssueId(issue.id)} in ${issue.repo} to blocked: a dead factory left it in progress.`,
      'warn',
    )
  }
  // Paused repos too: a job may have died in one just before it was paused.
  const reachable = store
    .listRepos()
    .filter(({ state }) => state !== 'disabled')
  for (const { repo } of reachable) {
    try {
      const swept = await sweepStale(createGh(repo))
      if (swept > 0) {
        note(
          store,
          `Parked ${swept} item(s) in ${repo} that a dead factory left in progress.`,
          'warn',
        )
      }
    } catch (error) {
      note(
        store,
        `Could not sweep ${repo} for stale items: ${errorText(error)}`,
        'warn',
      )
    }
  }
}

const MOVED: Record<PrMoveTo, { why: string; level: EventLevel }> = {
  done: { why: 'merged', level: 'info' },
  wontfix: { why: 'was closed without merging', level: 'info' },
  'needs-human': { why: 'was closed without merging', level: 'warn' },
  'in-review': { why: 'is waiting for the agent’s review', level: 'info' },
  'human-review': { why: 'is reviewed and ready for a person', level: 'info' },
  blocked: { why: 'failed its review', level: 'warn' },
}

/** How long a PR may be missing from the list before it is worth a warning: search lags a new one. */
const UNLISTED_GRACE_MS = 60 * 60_000

/**
 * Moves each issue whose PR decides its status where the PR says, and says so.
 * `warned` holds the issues already reported missing from the PR list, so
 * each is reported once per run.
 */
export const settleReviewedIssues = async (
  store: Store,
  warned: Set<number>,
): Promise<void> => {
  const { moves, failures, unlisted } = await pollPrs(ghText, store)
  for (const { issue, pr, to } of moves) {
    const { why, level } = MOVED[to]
    note(
      store,
      `Moved ${formatIssueId(issue.id)} in ${issue.repo} to ${to}: PR #${pr} ${why}.`,
      level,
    )
  }
  for (const { repo, error } of failures) {
    note(
      store,
      `Could not check the PRs of the issues awaiting review in ${repo}: ${errorText(error)}`,
      'warn',
    )
  }
  for (const { issue, pr } of unlisted) {
    const waited = Date.now() - Date.parse(issue.statusChangedAt)
    if (waited < UNLISTED_GRACE_MS || warned.has(issue.id)) continue
    warned.add(issue.id)
    note(
      store,
      `${formatIssueId(issue.id)} in ${issue.repo} is \`${issue.status}\`, but PR #${pr} is not in the repo's PR list. Check the PR, then set the issue's status on the dashboard.`,
      'warn',
    )
  }
}

const outcome = (succeeded: boolean): JobResult =>
  succeeded ? 'succeeded' : 'failed'

const dispatch = async (deps: Deps, job: Job): Promise<JobResult> => {
  switch (job.kind) {
    case 'review':
      return outcome(await reviewPullRequest(deps, job.item.pr))
    case 'implement':
      return implementIssue(deps, job.item.issue)
    case 'explore':
      return exploreIssues(deps)
    case 'spec':
      return advanceSpecs(
        deps,
        job.items.map(({ issue }) => issue),
      )
  }
}

/** Runs one job, keeping the Mac awake while it does. */
export const runJob = async (
  base: DaemonDeps,
  repo: RepoRecord,
  job: Job,
): Promise<JobResult> => {
  const awake = spawn('caffeinate', ['-i', '-w', String(process.pid)], {
    stdio: 'ignore',
  })
  awake.on('error', () => undefined)
  try {
    return await dispatch({ ...base, repo, gh: createGh(repo.repo) }, job)
  } finally {
    awake.kill()
  }
}

type Running = { readonly job: Job; readonly done: Promise<void> }

/** The store, also collecting the id of every job record a run starts. */
const recordingJobIds = (store: Store, ids: string[]): Store => ({
  ...store,
  startJob: (job) => {
    store.startJob(job)
    ids.push(job.id)
  },
})

const commandResult = (text: string, ids: readonly string[]): string =>
  ids.length === 0 ? text : `${text} (job ${ids.join(', ')})`

const FINISHED: Record<JobResult, string> = {
  succeeded: 'succeeded',
  failed: 'did not succeed',
  'nothing-to-do': 'found nothing to do',
}

/** A finished job's result, as recorded on the command that queued it. */
const ANSWERED: Record<JobResult, string> = {
  succeeded: 'Succeeded.',
  failed: 'Failed.',
  'nothing-to-do': 'Found nothing to do.',
}

/** Polls the labels and runs what they ask for until Ctrl-C. Waits for running jobs to clean up before it returns. */
export const watch = async (
  deps: DaemonDeps,
  /** Repos whose labels startup already ensured. */
  prepared = new Set<string>(),
): Promise<void> => {
  const { settings, store } = deps
  const running = new Map<string, Running>()
  // Jobs that found nothing to do, and when. Not picked again for an
  // interval, or a drained spec would be surveyed in a tight loop.
  const idleJobs = new Map<string, { job: Job; at: number }>()
  let cursor: string | undefined
  const warnedUnlisted = new Set<number>()

  const start = (repo: RepoRecord, job: Job, commandId?: number) => {
    const ids: string[] = []
    const answer = (text: string) => {
      if (commandId !== undefined) {
        store.consumeCommand(commandId, commandResult(text, ids))
      }
    }
    if (commandId === undefined) {
      note(store, `Starting: ${describeJob(job)}`)
    } else {
      // Consumed before it runs: a job that takes the daemon down must not run again.
      answer('Started.')
      note(
        store,
        `Starting: ${describeJob(job)}, queued as command ${commandId}`,
      )
    }
    const done = runJob(
      { ...deps, store: recordingJobIds(store, ids) },
      repo,
      job,
    )
      .then((result) => {
        // An implement job finds nothing only when it lost its claim. The
        // issue has left the ready list already, and must not be held back
        // if the operator sets it ready again.
        if (result === 'nothing-to-do' && isBatchJob(job)) {
          idleJobs.set(jobKey(job), { job, at: Date.now() })
        }
        answer(ANSWERED[result])
        note(store, `Finished: ${describeJob(job)} ${FINISHED[result]}.`)
      })
      .catch((error: unknown) => {
        answer(`Failed before it could clean up: ${errorText(error)}`)
        note(
          store,
          `${describeJob(job)} failed before it could clean up: ${errorText(error)}`,
          'error',
        )
      })
      .finally(() => running.delete(jobKey(job)))
    running.set(jobKey(job), { job, done })
  }

  const tick = async (): Promise<void> => {
    await ensureRepoLabels(store, prepared)
    await pruneOldWorktrees(settings)
    await settleReviewedIssues(store, warnedUnlisted)
    const repos = store.listRepos()
    const names = repos
      .filter(({ state }) => state === 'active')
      .map(({ repo }) => repo)
    let taken: Taken = await takeSnapshot(ghText, names)
    if (taken.searchError !== undefined) {
      note(
        store,
        `The label search failed, so each repo was listed instead: ${errorText(taken.searchError)}`,
        'warn',
      )
    }
    const triage = triageCommands(
      store.pendingCommands(),
      repos,
      store.getIssue,
    )
    for (const { commandId, reason } of triage.rejected) {
      store.consumeCommand(commandId, `Rejected: ${reason}`)
      note(store, `Rejected command ${commandId}: ${reason}`, 'warn')
    }
    let queued: readonly QueuedJob[] = triage.queued
    for (const [key, { at }] of idleJobs) {
      if (Date.now() - at >= settings.intervalMs) idleJobs.delete(key)
    }
    while (running.size < settings.concurrency && !deps.stopping()) {
      const selection: Selection = {
        repos,
        // Read afresh each pick: a job claims its issue as it starts.
        snapshot: addStoreIssues(taken.snapshot, {
          implement: store.listWaitingIssues('implement'),
          explore: store.listWaitingIssues('explore'),
          spec: store.listWaitingIssues('spec'),
        }),
        cursor,
        busy: [...running.values()].map(({ job }) => job),
        idle: [...idleJobs.values()].map(({ job }) => job),
        queued,
      }
      const { job, cursor: next, commandId } = pickJob(selection)
      if (!job) return
      const repo = repos.find((entry) => entry.repo === job.repo)
      if (commandId !== undefined) {
        queued = queued.filter((entry) => entry.commandId !== commandId)
        if (repo) start(repo, job, commandId)
        else
          store.consumeCommand(
            commandId,
            `Rejected: ${job.repo} is not registered.`,
          )
        continue
      }
      if (job.kind !== 'review') {
        // The store is never stale: the next pick reads it again. An
        // explore or spec job claims whatever is still waiting when it starts.
        if (job.kind === 'implement' && !isIssueStillReady(store.getIssue, job))
          continue
        cursor = next
        if (repo) start(repo, job)
        continue
      }
      // A view that fails (the item was deleted or moved) counts as stale too:
      // the listing will not return it, so the tick does not fail on it again.
      const wanted =
        taken.source !== 'search' ||
        (await isStillWanted(ghText, job).catch((error: unknown) => {
          note(
            store,
            `Could not view ${describeJob(job)}: ${errorText(error)}`,
            'warn',
          )
          return false
        }))
      if (!wanted) {
        note(
          store,
          `The label search looks stale: ${describeJob(job)} no longer wants a job. Listing each repo instead.`,
          'warn',
        )
        taken = await takeSnapshot(ghText, names, { search: false })
        continue
      }
      cursor = next
      if (repo) start(repo, job)
    }
  }

  const idle = async (wait: { over: boolean }): Promise<void> => {
    const until = Date.now() + settings.intervalMs
    while (!wait.over && !deps.stopping() && Date.now() < until) {
      await sleep(500)
    }
  }

  note(
    store,
    `Watching ${activeRepos(store).length} active repo(s) every ${settings.intervalMs / 1000}s, up to ${settings.concurrency} job(s) at once. Ctrl-C to stop.`,
  )
  while (!deps.stopping()) {
    try {
      await tick()
    } catch (error) {
      if (!deps.stopping()) {
        note(store, `Tick failed: ${errorText(error)}`, 'warn')
      }
    }
    if (deps.stopping()) break
    // Poll again as soon as a job ends; with a free slot, also after the interval.
    const wait = { over: false }
    const waits = [...running.values()].map(({ done }) => done)
    if (running.size < settings.concurrency) waits.push(idle(wait))
    await Promise.race(waits)
    wait.over = true
  }
  if (running.size > 0) {
    say(`Waiting for ${running.size} job(s) to clean up.`)
    await Promise.allSettled([...running.values()].map(({ done }) => done))
  }
  note(store, 'Stopped watching.')
}
