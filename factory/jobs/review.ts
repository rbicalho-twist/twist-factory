import * as fs from 'node:fs'

import { freePort, runAgent } from '../agent'
import { fetchRefs } from '../clone'
import { attachFlags, attempt, errorText } from '../gh'
import { LABEL } from '../labels'
import { promptArgs } from '../repo-config'
import { closedIssue, renderTicket, type Issue } from '../ticket'
import {
  cleanUpWorktree,
  createWorkspace,
  git,
  prepareWorktree,
  readRunFile,
  runFile,
  writeRunFile,
  type Workspace,
} from '../workspace'
import {
  agentBrowserGuide,
  jobRef,
  logTail,
  noteFailure,
  prepareRepo,
  status,
  stopIfStopping,
  type Deps,
} from './context'
import { pushBranch } from './ship'

// `agent:review` on a pull request. Memory-less on purpose: the reviewer
// starts from a cold worktree and three primary sources (the diff, the
// repo's standards and the ticket the PR closes) and nothing from the run
// that built it. It fixes what it can as commits, leaves the rest as inline
// comments, posts a verdict, and marks the PR ready. The trigger label comes
// off first, so putting it back on is how you retry.

export const REVIEW_TIMEOUT_MINUTES = 45

type PrInfo = {
  readonly title: string
  readonly body: string
  readonly headRefName: string
  readonly headRefOid: string
  readonly baseRefName: string
  readonly isCrossRepository: boolean
}

type Review = {
  readonly pr: number
  info?: PrInfo
  failure?: string
  fallbackBranch?: string
  fallbackUrl?: string
}

/** The ticket the PR closes, with comments from people with write access only. */
const writeSpec = async (deps: Deps, ws: Workspace, body: string) => {
  const issue = closedIssue(body)
  const spec =
    issue === null
      ? 'No spec available: this PR does not say which ticket it closes.'
      : renderTicket(
          await deps.gh.json<Issue>([
            'issue',
            'view',
            String(issue),
            '--json',
            'number,title,body,comments',
          ]),
        )
  writeRunFile(ws, 'review-spec.md', spec)
}

const lastLine = (output: string): string =>
  output.trim().split('\n').at(-1) ?? ''

/** Pushes the review's commits. If the branch moved, they go to a branch of their own and a draft PR. */
const pushFixes = async (deps: Deps, ws: Workspace, job: Review) => {
  const info = job.info
  if (!info) return
  const dirty = await git(ws, 'status', '--porcelain')
  if (dirty) {
    ws.log.line(
      `The review left uncommitted changes. Only its commits are pushed.\n${dirty}`,
      'warn',
    )
  }
  if ((await git(ws, 'rev-parse', 'HEAD')) === info.headRefOid) {
    ws.log.line('The review made no commits. Nothing to push.')
    return
  }
  try {
    await pushBranch(ws, info.headRefName)
    return
  } catch {
    job.fallbackBranch = `${info.headRefName}-${ws.stamp}`
    ws.log.line(
      `The push to ${info.headRefName} was rejected. Pushing to ${job.fallbackBranch}.`,
      'warn',
    )
  }
  stopIfStopping(deps)
  await pushBranch(ws, job.fallbackBranch)
  writeRunFile(
    ws,
    'review-fallback.md',
    `The \`agent:review\` run on #${job.pr} committed fixes on top of \`${info.headRefName}\`, but \`${info.headRefName}\` moved during the run and the push was rejected. These are those fixes, so they are not lost. Keep this PR or #${job.pr}, and close the other.\n\nBuilt unattended ${jobRef(deps, ws)}.`,
  )
  job.fallbackUrl = lastLine(
    await deps.gh.text([
      'pr',
      'create',
      '--draft',
      '--base',
      info.baseRefName,
      '--head',
      job.fallbackBranch,
      '--title',
      `${info.title} (review ${ws.stamp})`,
      '--body-file',
      runFile(ws, 'review-fallback.md'),
    ]),
  )
}

const runReview = async (deps: Deps, ws: Workspace, job: Review) => {
  const info = await deps.gh.json<PrInfo>([
    'pr',
    'view',
    String(job.pr),
    '--json',
    'title,body,headRefName,headRefOid,baseRefName,isCrossRepository',
  ])
  job.info = info
  // Reviewing a stranger's code with your credentials is how a factory gets robbed.
  if (info.isCrossRepository) {
    throw new Error('The factory does not review pull requests from forks.')
  }
  await writeSpec(deps, ws, info.body)
  stopIfStopping(deps)
  const { clone, config } = await prepareRepo(deps, ws)
  stopIfStopping(deps)
  await fetchRefs(clone, [`refs/pull/${job.pr}/head`], ws.log)
  await prepareWorktree(ws, clone, config, info.headRefOid)
  stopIfStopping(deps)
  const port = await freePort()
  await runAgent(deps.settings, ws, {
    script: 'review/review.ts',
    port,
    model: config.model,
    excludeFile: clone.excludeFile,
    promptArgs: promptArgs(config, {
      port,
      agentBrowserGuide: agentBrowserGuide(deps.settings),
    }),
    extra: {
      PR_NUMBER: String(job.pr),
      BRANCH: info.headRefName,
      BASE_REF: info.baseRefName,
    },
  })
  stopIfStopping(deps)
  await pushFixes(deps, ws, job)
}

const postVerdict = async (deps: Deps, ws: Workspace, job: Review) => {
  const branch = job.info?.headRefName ?? 'the PR branch'
  const parts = [
    readRunFile(ws, 'review-verdict.md').trim() ||
      'The review run produced no verdict. Re-add `agent:review` to retry.',
  ]
  if (job.fallbackBranch) {
    parts.push(
      `The push of this review's fixes to \`${branch}\` was **rejected**: the branch moved during this run. Nothing was force-pushed.\nThe fixes are on \`${job.fallbackBranch}\`${job.fallbackUrl ? `, opened as ${job.fallbackUrl}` : ''}. Labelled \`agent:blocked\`: keep one of the two PRs.`,
    )
  }
  if (job.failure) parts.push(`${job.failure}${logTail(ws)}`)
  parts.push(
    `---\n\nReviewed by the factory's reviewer ${jobRef(deps, ws)}. This run saw the diff, the standards and the ticket, and nothing else.`,
  )
  writeRunFile(ws, 'review-verdict.final.md', parts.join('\n\n'))
  await deps.gh.text([
    'pr',
    'comment',
    String(job.pr),
    '--body-file',
    runFile(ws, 'review-verdict.final.md'),
    ...attachFlags(ws.evidenceDir),
  ])
}

/** Inline comments go where the fixes went: the fallback PR if the push was rejected. */
const postInlineComments = async (deps: Deps, ws: Workspace, job: Review) => {
  const file = runFile(ws, 'review-comments.json')
  if (!fs.existsSync(file)) return
  const review = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    comments: unknown[]
  }
  if (review.comments.length === 0) return
  const target = job.fallbackUrl?.split('/').at(-1) ?? String(job.pr)
  await deps.gh.text([
    'api',
    '--method',
    'POST',
    `repos/${deps.gh.repo}/pulls/${target}/reviews`,
    '--input',
    file,
    '--silent',
  ])
}

/**
 * Ready only when a real verdict was posted: its `## Standards:` heading is
 * how we tell. Pass or fail. A rejected push leaves it a draft: the fixes are
 * on the fallback PR, and a person has to choose between the two.
 */
const markReady = async (deps: Deps, ws: Workspace, job: Review) => {
  if (job.fallbackBranch) return
  if (readRunFile(ws, 'review-verdict.md').includes('## Standards:')) {
    await deps.gh.text(['pr', 'ready', String(job.pr)])
  } else {
    throw new Error('The review wrote no verdict, so the PR stays a draft.')
  }
}

/** Runs one review job to the end. Returns whether it succeeded. */
export const reviewPullRequest = async (
  deps: Deps,
  pr: number,
): Promise<boolean> => {
  const ws = createWorkspace(deps.settings, deps.store, {
    repo: deps.repo.repo,
    kind: 'review',
    items: [pr],
    name: `review-${pr}`,
    timeoutMinutes: REVIEW_TIMEOUT_MINUTES,
  })
  ws.log.line(`Starting: review ${deps.repo.repo}#${pr} as job ${ws.id}`)
  const target = { kind: 'pr', number: pr } as const
  const job: Review = { pr }
  let ended: { status: 'succeeded' | 'blocked' | 'failed'; outcome: string } = {
    status: 'succeeded',
    outcome: `Reviewed #${pr}`,
  }
  try {
    await deps.gh.labels(target, {
      remove: [LABEL.review, LABEL.blocked],
      add: [LABEL.inProgress],
    })
    await runReview(deps, ws, job)
  } catch (error) {
    ended = noteFailure(deps, ws, error)
    job.failure = ended.outcome
  }
  await attempt(ws.log, 'Posting the verdict', () => postVerdict(deps, ws, job))
  // These run only when the review itself got through.
  const finish = [
    ['Posting the inline comments', postInlineComments],
    ['Marking ready', markReady],
  ] as const
  for (const [what, step] of finish) {
    if (ended.status !== 'succeeded') break
    try {
      await step(deps, ws, job)
    } catch (error) {
      ended = noteFailure(deps, ws, new Error(`${what}: ${errorText(error)}`))
      // The verdict is already out; say why the PR did not move on.
      await attempt(ws.log, 'Reporting back', () =>
        deps.gh.comment(
          target,
          status(
            `Reviewer run **failure** ${jobRef(deps, ws)}: ${ended.outcome} Labelled \`agent:blocked\`. Re-add \`agent:review\` to retry.`,
          ),
        ),
      )
    }
  }
  // A rejected push is blocked too: a person has to choose between the two PRs.
  if (ended.status === 'succeeded' && job.fallbackBranch) {
    ended = {
      status: 'blocked',
      outcome: `The push to ${job.info?.headRefName} was rejected; the fixes are on ${job.fallbackUrl ?? job.fallbackBranch}.`,
    }
  }
  if (ended.status !== 'succeeded') {
    await attempt(ws.log, 'Marking blocked', () =>
      deps.gh.labels(target, { add: [LABEL.blocked] }),
    )
  }
  await attempt(ws.log, 'Removing in-progress', () =>
    deps.gh.labels(target, { remove: [LABEL.inProgress] }),
  )
  await cleanUpWorktree(ws, ended.status === 'succeeded')
  ws.log.line(`Finished: ${ended.status}. ${ended.outcome}`)
  ws.finish(ended.status, ended.outcome)
  return ended.status === 'succeeded'
}
