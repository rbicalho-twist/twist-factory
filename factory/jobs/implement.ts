import { attempt, errorText } from '../gh'
import { formatIssueId, retryHint } from '../store/issues'
import type { IssueRecord } from '../store/types'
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

// A `ready` issue in the store: claim it, build it on a new branch, open a
// draft PR and hand that to the reviewer. The claim is a compare-and-set
// from `ready` to `in-progress`, so an issue the operator moved first is
// skipped. Once the PR opens the issue is `in-review`; a job that fails
// before then leaves it `blocked`, with an `error` entry saying why.
// Setting it back to `ready` on the dashboard is how you retry.

export const IMPLEMENT_TIMEOUT_MINUTES = 45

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

const build = async (deps: Deps, ws: Workspace, job: Build): Promise<void> => {
  const { issue } = job
  const prepared = await prepareDefaultBranch(deps, ws)
  writeRunFile(
    ws,
    'ticket.md',
    renderLocalTicket(issue, deps.store.listActivity(issue.id)),
  )
  const base = await git(ws, 'rev-parse', 'HEAD')
  await runRepoAgent(deps, ws, prepared, 'implement/implement.ts')
  await checkCommitted(ws, base)
  stopIfStopping(deps)
  await pushBranch(ws, job.branch)
  stopIfStopping(deps)
  job.prUrl = await openDraftPr(deps, ws, {
    base: prepared.clone.defaultBranch,
    title: issue.title,
    branch: job.branch,
    fallbackBody: "Built by the factory's implementer.",
    footer: [
      ...ticketFooter(issue),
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
 * Claims local issue `id` and runs one implement job to the end.
 * `nothing-to-do` when the issue was no longer `ready` to claim.
 */
export const implementIssue = async (
  deps: Deps,
  id: number,
): Promise<JobResult> => {
  const name = formatIssueId(id)
  const read = deps.store.getIssue(id)
  if (!read || !deps.store.setIssueStatus(id, 'ready', 'in-progress')) {
    return 'nothing-to-do'
  }
  // As claimed: edits are refused from here on, so this is what gets built.
  const issue: IssueRecord = { ...read, status: 'in-progress' }
  let ws: Workspace
  try {
    ws = createWorkspace(deps.settings, deps.store, {
      repo: deps.repo.repo,
      kind: 'implement',
      items: [{ issue: id }],
      name: `implement-loc-${id}`,
      timeoutMinutes: IMPLEMENT_TIMEOUT_MINUTES,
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
    `Starting: implement ${name} in ${deps.repo.repo} as job ${ws.id}`,
  )
  const job: Build = {
    issue,
    branch: `agent/loc-${id}-${ws.stamp}`,
  }
  let ended: { status: 'succeeded' | 'blocked' | 'failed'; outcome: string }
  try {
    await build(deps, ws, job)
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
