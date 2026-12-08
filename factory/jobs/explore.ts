import * as fs from 'node:fs'

import {
  applyOrder,
  nextStep,
  nextStepText,
  planProblems,
  type Plan,
  type PlanEntry,
} from '../explore-plan'
import { attempt, errorText } from '../gh'
import { issueRefs } from '../select'
import { sleep } from '../shell'
import { exploreRetryHint, formatIssueId } from '../store/issues'
import type { IssueRecord } from '../store/types'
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
  type Deps,
  type JobResult,
} from './context'

// Every `explore` issue in the repo, explored as one batch. The job claims
// each with a compare-and-set from `explore` to `in-progress`, skipping any
// the operator moved first. Two phases: the agent reads the batch, the
// repo's other open issues and the code, and hands back a plan; then the
// factory checks the plan, and only then writes. Each issue gets its
// findings as a `finding` entry, which the implementer reads, and moves to
// `ready`, `needs-human` or `duplicate`. A plan that breaks any rule is
// refused whole, and the batch is `blocked`.

export const EXPLORE_TIMEOUT_MINUTES = 45

/** The operator may move several issues to `explore` in a row. Let them all land before listing. */
const SETTLE_MS = 5_000

const names = (ids: readonly number[]): string =>
  ids.map(formatIssueId).join(', ')

/** Claims every `explore` issue in the job's repo, oldest first. Returns those it won. */
const claimBatch = (deps: Deps): IssueRecord[] =>
  deps.store
    .listWaitingIssues('explore')
    .filter(({ repo }) => repo.toLowerCase() === deps.repo.repo.toLowerCase())
    .filter(({ id }) => deps.store.setIssueStatus(id, 'explore', 'in-progress'))
    .map((issue) => ({ ...issue, status: 'in-progress' }))

/** Records the entry's findings, then moves the issue on. */
const applyEntry = (deps: Deps, ws: Workspace, entry: PlanEntry): void => {
  const name = formatIssueId(entry.id)
  deps.store.appendActivity({
    issueId: entry.id,
    jobId: ws.id,
    kind: 'finding',
    body: entry.findings ?? '',
  })
  const step = nextStep(entry)
  const moved =
    step.status === 'duplicate'
      ? deps.store.markIssueDuplicate(entry.id, 'in-progress', step.of)
      : deps.store.setIssueStatus(entry.id, 'in-progress', step.status)
  if (!moved) {
    ws.log.line(
      `${name} was no longer in progress, so it was left where it is.`,
      'warn',
    )
    return
  }
  deps.store.appendActivity({
    issueId: entry.id,
    jobId: ws.id,
    kind: 'status',
    body: `${nextStepText(entry)} Explored ${jobRef(deps, ws)}.`,
  })
  ws.log.line(`${name}: ${entry.tag}, moved to ${step.status}.`)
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
  others: readonly number[],
  applied: Set<number>,
): Promise<void> => {
  const prepared = await prepareDefaultBranch(deps, ws)
  await runRepoAgent(deps, ws, prepared, 'explore/explore.ts')
  const plan = readPlan(ws)
  const problems = planProblems(plan, batch, others)
  if (!plan || problems.length > 0) {
    throw new Error(
      `Refusing the plan. Nothing was written.\n${problems.join('\n')}`,
    )
  }
  // Once writing starts it finishes, Ctrl-C or not: half a plan applied is
  // harder to read than a whole one.
  for (const entry of applyOrder(plan)) {
    applyEntry(deps, ws, entry)
    applied.add(entry.id)
  }
}

/** Only the issues apply did not get to. One it did is already moved on. */
const blockUnfinished = (
  deps: Deps,
  batch: readonly number[],
  applied: ReadonlySet<number>,
  body: string,
  jobId: string | null,
): void => {
  for (const id of batch) {
    if (applied.has(id)) continue
    if (!deps.store.setIssueStatus(id, 'in-progress', 'blocked')) continue
    deps.store.appendActivity({ issueId: id, jobId, kind: 'error', body })
  }
}

/** The batch as the agent reads it, with what earlier runs found. */
const batchFile = (deps: Deps, issues: readonly IssueRecord[]) =>
  issues.map(({ id, title, description, createdAt }) => ({
    id,
    title,
    description,
    createdAt,
    findings: deps.store
      .listActivity(id, { kinds: ['finding'] })
      .map(({ body }) => body),
  }))

/** Explores the repo's `explore` issues. Nothing to do when there were none left to claim. */
export const exploreIssues = async (deps: Deps): Promise<JobResult> => {
  await sleep(SETTLE_MS)
  const issues = claimBatch(deps)
  if (issues.length === 0) return 'nothing-to-do'
  const batch = issues.map(({ id }) => id)
  let ws: Workspace
  try {
    ws = createWorkspace(deps.settings, deps.store, {
      repo: deps.repo.repo,
      kind: 'explore',
      items: issueRefs(batch),
      name: 'explore',
      timeoutMinutes: EXPLORE_TIMEOUT_MINUTES,
    })
  } catch (error) {
    // No job, so no log: the batch must not wait in progress for a restart.
    blockUnfinished(
      deps,
      batch,
      new Set(),
      `The explorer could not start on \`${deps.settings.hostname}\`: ${errorText(error)} ${exploreRetryHint}`,
      null,
    )
    throw error
  }
  ws.log.line(
    `Starting: explore ${deps.repo.repo} [${names(batch)}] as job ${ws.id}`,
  )
  const others = deps.store
    .listOpenIssues(deps.repo.repo)
    .filter(({ id }) => !batch.includes(id))
  // Titles and descriptions go straight into files the agent reads.
  writeRunFile(
    ws,
    'issues.json',
    JSON.stringify(batchFile(deps, issues), null, 2),
  )
  writeRunFile(
    ws,
    'open-issues.json',
    JSON.stringify(
      others.map(({ id, title, description, status }) => ({
        id,
        title,
        description,
        status,
      })),
      null,
      2,
    ),
  )
  const applied = new Set<number>()
  let ended: { status: 'succeeded' | 'blocked' | 'failed'; outcome: string }
  try {
    await exploreBatch(
      deps,
      ws,
      batch,
      others.map(({ id }) => id),
      applied,
    )
    ended = { status: 'succeeded', outcome: `Explored ${names(batch)}` }
  } catch (error) {
    ended = noteFailure(deps, ws, error)
    const { outcome } = ended
    await attempt(ws.log, 'Marking the batch blocked', async () => {
      blockUnfinished(
        deps,
        batch,
        applied,
        `Explore run failed ${jobRef(deps, ws)}. ${outcome} ${exploreRetryHint}${logTail(ws)}`,
        ws.id,
      )
    })
  }
  await cleanUpWorktree(ws, ended.status === 'succeeded')
  ws.log.line(`Finished: ${ended.status}. ${ended.outcome}`)
  ws.finish(ended.status, ended.outcome)
  return ended.status === 'succeeded' ? 'succeeded' : 'failed'
}
