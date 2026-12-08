import type { AgentScript } from '../agent'
import { attempt, errorText } from '../gh'
import { formatIssueId, retryHint } from '../store/issues'
import type { IssueRecord, ItemRef } from '../store/types'
import { renderLocalTicket, ticketFooter } from '../ticket'
import {
  cleanUpWorktree,
  createWorkspace,
  git,
  writeRunFile,
  type Workspace,
} from '../workspace'
import {
  jobRef,
  logTail,
  noteFailure,
  prepareDefaultBranch,
  runRepoAgent,
  stopIfStopping,
  type Deps,
  type JobResult,
} from './context'
import { checkCommitted, handToReviewer, openDraftPr, pushBranch } from './ship'

// A `ready` issue in the store, or a spec's `queued` child: claim it, build
// it on a new branch, open a draft PR and hand that to the reviewer. The
// claim is a compare-and-set to `in-progress`, so an issue the operator
// moved first is skipped. Once the PR opens the issue is `in-review`; a job
// that fails before then leaves it `blocked`, with an `error` entry saying
// why. Setting it back to `ready` (or `queued`) on the dashboard is how you
// retry.

export const IMPLEMENT_TIMEOUT_MINUTES = 45

/** What sets one kind of build apart: a one-off issue, or a spec's child. */
export type BuildPlan = {
  readonly kind: 'implement' | 'spec'
  /** The status the issue is claimed from. */
  readonly from: 'ready' | 'queued'
  /** Everything the job works, the issue included. */
  readonly items: readonly ItemRef[]
  /** Names the job's run dir and, with a stamp, its branch. */
  readonly name: string
  /** The branch, before its stamp. */
  readonly branch: string
  readonly timeoutMinutes: number
  readonly script: AgentScript
  readonly fallbackBody: string
  /** Run files the agent reads beside ticket.md. */
  readonly files?: Readonly<Record<string, string>>
  /** The spec, for a spec child: the PR footer names it. */
  readonly spec?: number
}

type Build = {
  readonly issue: IssueRecord
  readonly branch: string
  prUrl?: string
  /** Set once the issue records the PR and is `in-review`. */
  inReview?: boolean
  succeeded?: boolean
}

/** The PR number at the end of a `gh pr create` URL. */
export const prNumberOf = (url: string): number => {
  const match = /\/pull\/([0-9]+)\/?$/u.exec(url)
  if (!match) throw new Error(`Could not read a PR number from "${url}".`)
  return Number(match[1])
}

const build = async (
  deps: Deps,
  ws: Workspace,
  plan: BuildPlan,
  job: Build,
): Promise<void> => {
  const { issue } = job
  const prepared = await prepareDefaultBranch(deps, ws)
  writeRunFile(
    ws,
    'ticket.md',
    renderLocalTicket(issue, deps.store.listActivity(issue.id)),
  )
  for (const [name, text] of Object.entries(plan.files ?? {})) {
    writeRunFile(ws, name, text)
  }
  const base = await git(ws, 'rev-parse', 'HEAD')
  await runRepoAgent(deps, ws, prepared, plan.script)
  await checkCommitted(ws, base)
  stopIfStopping(deps)
  await pushBranch(ws, job.branch)
  stopIfStopping(deps)
  job.prUrl = await openDraftPr(deps, ws, {
    base: prepared.clone.defaultBranch,
    title: issue.title,
    branch: job.branch,
    fallbackBody: plan.fallbackBody,
    footer: [
      ...ticketFooter(issue, { spec: plan.spec }),
      '',
      `Built unattended ${jobRef(deps, ws)}.`,
      'The reviewer has been asked to read it. It stays a draft until the verdict is posted.',
    ],
  })
  deps.store.setIssuePr(issue.id, prNumberOf(job.prUrl))
  job.inReview = deps.store.setIssueStatus(issue.id, 'in-progress', 'in-review')
  stopIfStopping(deps)
  await handToReviewer(deps, job.prUrl)
}

/** What the job did, as an activity entry on the issue. */
const report = (
  deps: Deps,
  ws: Workspace,
  job: Build,
  outcome: string,
): { kind: 'status' | 'error'; body: string } => {
  const where = job.prUrl
    ? ` Pull request: ${job.prUrl}, from \`${job.branch}\`.`
    : ''
  if (job.succeeded === true) {
    return {
      kind: 'status',
      body: `Implementer run succeeded ${jobRef(deps, ws)}.${where}`,
    }
  }
  let retry = retryHint(job.issue)
  if (job.inReview === true) {
    // Only the hand-off failed: a new implement run would build a second PR.
    retry =
      'The pull request was not handed to the reviewer. Add `agent:review` to it to have it reviewed.'
  } else if (job.prUrl) {
    retry = `Close the pull request first, or the retry opens a second one. ${retry}`
  }
  return {
    kind: 'error',
    body: `Implementer run failed ${jobRef(deps, ws)}. ${outcome}${where} ${retry}${logTail(ws)}`,
  }
}

/**
 * Claims local issue `id` from `plan.from` and builds it to a draft PR.
 * `nothing-to-do` when the issue was no longer there to claim.
 */
export const buildIssue = async (
  deps: Deps,
  id: number,
  plan: BuildPlan,
): Promise<JobResult> => {
  const name = formatIssueId(id)
  const read = deps.store.getIssue(id)
  if (!read || !deps.store.setIssueStatus(id, plan.from, 'in-progress')) {
    return 'nothing-to-do'
  }
  // As claimed: edits are refused from here on, so this is what gets built.
  const issue: IssueRecord = { ...read, status: 'in-progress' }
  let ws: Workspace
  try {
    ws = createWorkspace(deps.settings, deps.store, {
      repo: deps.repo.repo,
      kind: plan.kind,
      items: plan.items,
      name: plan.name,
      timeoutMinutes: plan.timeoutMinutes,
    })
  } catch (error) {
    // No job, so no log: the issue must not wait in progress for a restart.
    deps.store.setIssueStatus(id, 'in-progress', 'blocked')
    deps.store.appendActivity({
      issueId: id,
      jobId: null,
      kind: 'error',
      body: `The implementer could not start on \`${deps.settings.hostname}\`: ${errorText(error)} ${retryHint(issue)}`,
    })
    throw error
  }
  ws.log.line(
    `Starting: ${plan.kind} ${name} in ${deps.repo.repo} as job ${ws.id}`,
  )
  const job: Build = { issue, branch: `${plan.branch}-${ws.stamp}` }
  let ended: { status: 'succeeded' | 'blocked' | 'failed'; outcome: string }
  try {
    await build(deps, ws, plan, job)
    job.succeeded = true
    ended = { status: 'succeeded', outcome: `Opened ${job.prUrl}` }
  } catch (error) {
    ended = noteFailure(deps, ws, error)
    // Ctrl-C lands here too. Once the issue is in review, it stays there.
    if (job.inReview !== true) {
      deps.store.setIssueStatus(id, 'in-progress', 'blocked')
    }
  }
  await attempt(ws.log, 'Reporting back', async () => {
    deps.store.appendActivity({
      issueId: id,
      jobId: ws.id,
      ...report(deps, ws, job, ended.outcome),
    })
  })
  await cleanUpWorktree(ws, job.succeeded === true)
  ws.log.line(`Finished: ${ended.status}. ${ended.outcome}`)
  ws.finish(ended.status, ended.outcome)
  return job.succeeded === true ? 'succeeded' : 'failed'
}

/**
 * Claims local issue `id` and runs one implement job to the end.
 * `nothing-to-do` when the issue was no longer `ready` to claim.
 */
export const implementIssue = (deps: Deps, id: number): Promise<JobResult> =>
  buildIssue(deps, id, {
    kind: 'implement',
    from: 'ready',
    items: [{ issue: id }],
    name: `implement-loc-${id}`,
    branch: `agent/loc-${id}`,
    timeoutMinutes: IMPLEMENT_TIMEOUT_MINUTES,
    script: 'implement/implement.ts',
    fallbackBody: "Built by the factory's implementer.",
  })
