import { freePort, runAgent } from '../agent'
import { attempt } from '../gh'
import { LABEL } from '../labels'
import { promptArgs } from '../repo-config'
import { renderTicket, STATUS_MARKER, type Issue } from '../ticket'
import {
  cleanUpWorktree,
  createWorkspace,
  git,
  prepareWorktree,
  writeRunFile,
  type Workspace,
} from '../workspace'
import {
  agentBrowserGuide,
  jobRef,
  logTail,
  noteFailure,
  prepareRepo,
  stopIfStopping,
  type Deps,
} from './context'
import { checkCommitted, handToReviewer, openDraftPr, pushBranch } from './ship'

// `agent:implement` on an issue: build it on a new branch, open a draft PR,
// and hand that to the reviewer. The trigger label comes off first, so
// putting it back on is how you retry.

export const IMPLEMENT_TIMEOUT_MINUTES = 45

type Build = {
  readonly issue: number
  readonly branch: string
  prUrl?: string
  succeeded?: boolean
}

const build = async (deps: Deps, ws: Workspace, job: Build): Promise<void> => {
  const { clone, config } = await prepareRepo(deps, ws)
  stopIfStopping(deps)
  await prepareWorktree(ws, clone, config, `origin/${clone.defaultBranch}`)
  const ticket = await deps.gh.json<Issue>([
    'issue',
    'view',
    String(job.issue),
    '--json',
    'number,title,body,labels,comments',
  ])
  stopIfStopping(deps)
  writeRunFile(ws, 'ticket.md', renderTicket(ticket))
  const base = await git(ws, 'rev-parse', 'HEAD')
  const port = await freePort()
  await runAgent(deps.settings, ws, {
    script: 'implement/implement.ts',
    port,
    model: config.model,
    excludeFile: clone.excludeFile,
    promptArgs: promptArgs(config, {
      port,
      agentBrowserGuide: agentBrowserGuide(deps.settings),
    }),
  })
  stopIfStopping(deps)
  await checkCommitted(ws, base)
  stopIfStopping(deps)
  await pushBranch(ws, job.branch)
  stopIfStopping(deps)
  job.prUrl = await openDraftPr(deps, ws, {
    base: clone.defaultBranch,
    title: ticket.title,
    branch: job.branch,
    fallbackBody: "Built by the factory's implementer.",
    footer: [
      `Closes #${job.issue}. Built unattended ${jobRef(deps, ws)}.`,
      'The reviewer has been asked to read it. It stays a draft until the verdict is posted.',
    ],
  })
  stopIfStopping(deps)
  await handToReviewer(deps, job.prUrl)
}

const report = (deps: Deps, ws: Workspace, job: Build): string => {
  const succeeded = job.succeeded === true
  const where = job.prUrl
    ? ` Pull request: ${job.prUrl}, from \`${job.branch}\`.`
    : ''
  let retry = ''
  if (!succeeded) {
    // With a PR open, only the hand-off failed: a new implement run would
    // build a second pull request.
    retry = job.prUrl
      ? ' The pull request was not handed to the reviewer. Add `agent:review` to it to have it reviewed.'
      : ' Re-add `agent:implement` to retry.'
  }
  const outcome = succeeded ? 'success' : 'failure'
  const tail = succeeded ? '' : logTail(ws)
  return `Implementer run **${outcome}** ${jobRef(deps, ws)}.${where}${retry}${tail}\n\n${STATUS_MARKER}`
}

/** Runs one implement job to the end. Returns whether it succeeded. */
export const implementIssue = async (
  deps: Deps,
  issue: number,
): Promise<boolean> => {
  const ws = createWorkspace(deps.settings, deps.store, {
    repo: deps.repo.repo,
    kind: 'implement',
    items: [issue],
    name: `implement-${issue}`,
    timeoutMinutes: IMPLEMENT_TIMEOUT_MINUTES,
  })
  ws.log.line(`Starting: implement ${deps.repo.repo}#${issue} as job ${ws.id}`)
  const target = { kind: 'issue', number: issue } as const
  const job: Build = { issue, branch: `agent/issue-${issue}-${ws.stamp}` }
  let ended: { status: 'succeeded' | 'blocked' | 'failed'; outcome: string }
  try {
    await deps.gh.labels(target, {
      remove: [LABEL.implement, LABEL.blocked],
      add: [LABEL.inProgress],
    })
    await build(deps, ws, job)
    job.succeeded = true
    ended = { status: 'succeeded', outcome: `Opened ${job.prUrl}` }
  } catch (error) {
    ended = noteFailure(deps, ws, error)
    await attempt(ws.log, 'Marking blocked', () =>
      deps.gh.labels(target, { add: [LABEL.blocked] }),
    )
  }
  await attempt(ws.log, 'Reporting back', () =>
    deps.gh.comment(target, report(deps, ws, job)),
  )
  await attempt(ws.log, 'Removing in-progress', () =>
    deps.gh.labels(target, { remove: [LABEL.inProgress] }),
  )
  await cleanUpWorktree(ws, job.succeeded === true)
  ws.log.line(`Finished: ${ended.status}. ${ended.outcome}`)
  ws.finish(ended.status, ended.outcome)
  return job.succeeded === true
}
