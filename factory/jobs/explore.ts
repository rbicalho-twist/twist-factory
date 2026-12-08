import * as fs from 'node:fs'

import {
  applyOrder,
  nextStep,
  nextStepText,
  planProblems,
  type Plan,
  type PlanEntry,
} from '../explore-plan'
import { attachFlags, attempt } from '../gh'
import { LABEL } from '../labels'
import { issueRefs } from '../select'
import { sleep } from '../shell'
import { withTrustedComments, type Issue } from '../ticket'
import {
  cleanUpWorktree,
  createWorkspace,
  runFile,
  writeRunFile,
  type Workspace,
} from '../workspace'
import {
  jobRef,
  logTail,
  noteFailure,
  prepareDefaultBranch,
  runRepoAgent,
  status,
  type Deps,
  type JobResult,
} from './context'

// `agent:explore` on any issue explores EVERY open issue in the repo
// carrying it, as one batch. Two phases: the agent reads and hands back a
// plan; then the factory checks the plan, and only then writes. The agent
// posts nothing itself. A plan that breaks any rule is refused whole, and the
// batch is marked `agent:blocked`.

export const EXPLORE_TIMEOUT_MINUTES = 45

/** Labels often go on several issues at once. Let them all land before listing. */
const SETTLE_MS = 5_000

type BatchIssue = Issue & { readonly number: number }

const listBatch = (deps: Deps): Promise<BatchIssue[]> =>
  deps.gh.json<BatchIssue[]>([
    'issue',
    'list',
    '--state',
    'open',
    '--label',
    LABEL.explore,
    '--limit',
    '100',
    '--json',
    'number,title,body,createdAt,comments',
  ])

const closeAsDuplicate = (deps: Deps, issue: number): Promise<string> =>
  deps.gh.text([
    'api',
    '--method',
    'PATCH',
    `repos/${deps.gh.repo}/issues/${issue}`,
    '-f',
    'state=closed',
    '-f',
    'state_reason=duplicate',
    '--silent',
  ])

const applyEntry = async (deps: Deps, ws: Workspace, entry: PlanEntry) => {
  const target = { kind: 'issue', number: entry.number } as const
  // Not a status line: these findings are what the implementer most needs to read.
  writeRunFile(
    ws,
    `comment-${entry.number}.md`,
    `${entry.comment ?? ''}\n\n---\n\n_${nextStepText(entry)}_ Explored ${jobRef(deps, ws)}.\n`,
  )
  await deps.gh.text([
    'issue',
    'comment',
    String(entry.number),
    '--body-file',
    runFile(ws, `comment-${entry.number}.md`),
    // This issue's screenshots, evidence/<n>-*.png.
    ...attachFlags(ws.evidenceDir, `${entry.number}-`),
  ])
  const step = nextStep(entry)
  if (step.kind === 'duplicate') {
    await deps.gh.labels(target, { remove: [LABEL.inProgress] })
    await closeAsDuplicate(deps, entry.number)
    ws.log.line(`#${entry.number}: closed as a duplicate of #${step.of}.`)
    return
  }
  const next = step.kind === 'implement' ? LABEL.implement : LABEL.needsAHuman
  await deps.gh.labels(target, { remove: [LABEL.inProgress], add: [next] })
  ws.log.line(`#${entry.number}: ${entry.tag}, labelled ${next}.`)
}

const readPlan = (ws: Workspace): Plan | null => {
  const file = runFile(ws, 'plan.json')
  return fs.existsSync(file)
    ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Plan)
    : null
}

const exploreBatch = async (
  deps: Deps,
  ws: Workspace,
  batch: readonly number[],
): Promise<void> => {
  const prepared = await prepareDefaultBranch(deps, ws)
  await runRepoAgent(deps, ws, prepared, 'explore/explore.ts')
  const plan = readPlan(ws)
  const problems = planProblems(plan, batch)
  if (!plan || problems.length > 0) {
    throw new Error(
      `Refusing the plan. Nothing was written.\n${problems.join('\n')}`,
    )
  }
  // Once writing starts it finishes, Ctrl-C or not: half a plan applied is
  // harder to read than a whole one.
  for (const entry of applyOrder(plan)) await applyEntry(deps, ws, entry)
}

/** Only the issues apply did not get to. One it did is already moved on. */
const blockUnfinished = async (
  deps: Deps,
  ws: Workspace,
  batch: readonly number[],
): Promise<void> => {
  for (const issue of batch) {
    const { state, labels } = await deps.gh.json<{
      state: string
      labels: { name: string }[]
    }>(['issue', 'view', String(issue), '--json', 'state,labels'])
    if (state !== 'OPEN') continue
    if (!labels.some(({ name }) => name === LABEL.inProgress)) continue
    const target = { kind: 'issue', number: issue } as const
    await deps.gh.labels(target, { add: [LABEL.blocked] })
    await deps.gh.comment(
      target,
      status(
        `Explore run **failed** ${jobRef(deps, ws)}. Labelled \`agent:blocked\`. Re-add \`agent:explore\` to retry.${logTail(ws)}\n\n`,
      ),
    )
  }
}

/** Explores the repo's `agent:explore` batch. Nothing to do when the batch was empty by the time it was listed. */
export const exploreIssues = async (deps: Deps): Promise<JobResult> => {
  await sleep(SETTLE_MS)
  const issues = await listBatch(deps)
  if (issues.length === 0) return 'nothing-to-do'
  const batch = issues.map(({ number }) => number).sort((a, b) => a - b)
  const ws = createWorkspace(deps.settings, deps.store, {
    repo: deps.repo.repo,
    kind: 'explore',
    items: issueRefs(batch),
    name: 'explore',
    timeoutMinutes: EXPLORE_TIMEOUT_MINUTES,
  })
  ws.log.line(
    `Starting: explore ${deps.repo.repo} [${batch.join(',')}] as job ${ws.id}`,
  )
  // Titles and bodies go straight into a file the agent reads.
  writeRunFile(
    ws,
    'issues.json',
    JSON.stringify(issues.map(withTrustedComments), null, 2),
  )
  let ended: { status: 'succeeded' | 'blocked' | 'failed'; outcome: string }
  try {
    for (const issue of batch) {
      await deps.gh.labels(
        { kind: 'issue', number: issue },
        { remove: [LABEL.explore, LABEL.blocked], add: [LABEL.inProgress] },
      )
    }
    await exploreBatch(deps, ws, batch)
    ended = {
      status: 'succeeded',
      outcome: `Explored ${batch.map((n) => `#${n}`).join(', ')}`,
    }
  } catch (error) {
    ended = noteFailure(deps, ws, error)
    await attempt(ws.log, 'Marking the batch blocked', () =>
      blockUnfinished(deps, ws, batch),
    )
  }
  for (const issue of batch) {
    await attempt(ws.log, `Removing in-progress from #${issue}`, () =>
      deps.gh.labels(
        { kind: 'issue', number: issue },
        { remove: [LABEL.inProgress] },
      ),
    )
  }
  await cleanUpWorktree(ws, ended.status === 'succeeded')
  ws.log.line(`Finished: ${ended.status}. ${ended.outcome}`)
  ws.finish(ended.status, ended.outcome)
  return ended.status === 'succeeded' ? 'succeeded' : 'failed'
}
