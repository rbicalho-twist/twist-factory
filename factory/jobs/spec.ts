import * as fs from 'node:fs'

import { attempt, errorText } from '../gh'
import { say } from '../shell'
import { queueProblems, surveyQueue } from '../spec-survey'
import { formatIssueId, specRetryHint } from '../store/issues'
import type { NewSpecChild } from '../store/store'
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
  stopIfStopping,
  type Deps,
  type JobResult,
} from './context'
import { buildSpecTicket, renderSpec } from './spec-ticket'

// A `spec` issue in the store. Each time the daemon gets here it surveys the
// repo's specs in turn and moves the first one with work on by one step:
// decompose it into children if it has none, or build its frontier child. A
// spec whose children are all `done` moves to `done`. The store is the
// program counter; the daemon remembers nothing between ticks.

export const DECOMPOSE_TIMEOUT_MINUTES = 30

type Ticket = {
  title: string
  body: string
  position: number
  shape: string
  depends_on: number[]
}

/** The decompose run's queue, as children to file. Throws when it would never drain. */
const readQueue = (ws: Workspace): NewSpecChild[] => {
  const file = runFile(ws, 'queue.json')
  if (!fs.existsSync(file)) throw new Error('The decompose run wrote no queue.')
  const { tickets } = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    tickets: Ticket[]
  }
  const children = [...tickets]
    .sort((a, b) => a.position - b.position)
    .map((ticket) => ({
      title: ticket.title,
      description: ticket.body,
      position: ticket.position,
      dependsOn: ticket.depends_on,
    }))
  const problems = queueProblems(children)
  if (problems.length > 0) {
    throw new Error(
      `Refusing the queue. Nothing was filed.\n${problems.join('\n')}`,
    )
  }
  return children
}

const runDecompose = async (
  deps: Deps,
  ws: Workspace,
  spec: IssueRecord,
): Promise<IssueRecord[]> => {
  const prepared = await prepareDefaultBranch(deps, ws)
  writeRunFile(ws, 'spec.md', renderSpec(deps.store, spec))
  await runRepoAgent(deps, ws, prepared, 'implement-spec/decompose.ts')
  const children = readQueue(ws)
  stopIfStopping(deps)
  if (deps.store.getIssue(spec.id)?.status !== 'in-progress') {
    throw new Error(
      `${formatIssueId(spec.id)} was moved during the run, so no children were filed.`,
    )
  }
  return deps.store.createSpecChildren(spec.id, children)
}

/**
 * Claims the spec and decomposes it into its children. The spec waits
 * `in-progress` meanwhile, so its description cannot change under the run,
 * and goes back to `spec` once its children are filed. A failed run leaves
 * it `blocked`, or the next tick would decompose it again, and the one after.
 */
const decompose = async (deps: Deps, spec: IssueRecord): Promise<JobResult> => {
  const id = spec.id
  if (!deps.store.setIssueStatus(id, 'spec', 'in-progress')) {
    return 'nothing-to-do'
  }
  const fail = (jobId: string | null, text: string) => {
    deps.store.setIssueStatus(id, 'in-progress', 'blocked')
    deps.store.appendActivity({ issueId: id, jobId, kind: 'error', body: text })
  }
  let ws: Workspace
  try {
    ws = createWorkspace(deps.settings, deps.store, {
      repo: deps.repo.repo,
      kind: 'spec',
      items: [{ issue: id }],
      name: `decompose-loc-${id}`,
      timeoutMinutes: DECOMPOSE_TIMEOUT_MINUTES,
    })
  } catch (error) {
    // No job, so no log: the spec must not wait in progress for a restart.
    fail(
      null,
      `The decomposer could not start on \`${deps.settings.hostname}\`: ${errorText(error)} ${specRetryHint}`,
    )
    throw error
  }
  ws.log.line(
    `Starting: decompose ${formatIssueId(id)} in ${deps.repo.repo} as job ${ws.id}`,
  )
  let ended: { status: 'succeeded' | 'blocked' | 'failed'; outcome: string }
  try {
    const children = await runDecompose(deps, ws, spec)
    const names = children.map(({ id: child }) => formatIssueId(child))
    ended = {
      status: 'succeeded',
      outcome: `Decomposed ${formatIssueId(id)} into ${names.join(', ')}`,
    }
    if (!deps.store.setIssueStatus(id, 'in-progress', 'spec')) {
      ws.log.line(
        `${formatIssueId(id)} was no longer in progress, so it was left where it is.`,
        'warn',
      )
    }
    await attempt(ws.log, 'Reporting back', async () => {
      deps.store.appendActivity({
        issueId: id,
        jobId: ws.id,
        kind: 'status',
        body: `Decomposed into ${children.length} children, ${names.join(', ')}, ${jobRef(deps, ws)}. The factory builds them one at a time from here.`,
      })
    })
  } catch (error) {
    ended = noteFailure(deps, ws, error)
    await attempt(ws.log, 'Parking the spec', async () => {
      fail(
        ws.id,
        `Decomposing this spec failed ${jobRef(deps, ws)}. ${ended.outcome} ${specRetryHint}${logTail(ws)}`,
      )
    })
  }
  await cleanUpWorktree(ws, ended.status === 'succeeded')
  ws.log.line(`Finished: ${ended.status}. ${ended.outcome}`)
  ws.finish(ended.status, ended.outcome)
  return ended.status === 'succeeded' ? 'succeeded' : 'failed'
}

/** Moves a spec whose children are all `done` to `done`, too. False when the operator moved it first. */
const finish = (deps: Deps, spec: IssueRecord): boolean => {
  if (!deps.store.setIssueStatus(spec.id, 'spec', 'done')) return false
  deps.store.appendActivity({
    issueId: spec.id,
    jobId: null,
    kind: 'status',
    body: 'Every child is done, so the spec is too.',
  })
  return true
}

const lastSurvey = new Map<number, string>()

/** Says what a spec's survey found, once, not every tick. */
const report = (deps: Deps, spec: IssueRecord, text: string): void => {
  if (lastSurvey.get(spec.id) === text) return
  lastSurvey.set(spec.id, text)
  const message = `Spec ${formatIssueId(spec.id)} in ${spec.repo}: ${text}`
  say(message)
  deps.store.recordEvent(null, 'info', message)
}

/** The specs to survey: those given, or else every `spec` in the job's repo, oldest first. */
const specsToSurvey = (deps: Deps, given: readonly number[]): number[] =>
  given.length > 0
    ? [...given]
    : deps.store
        .listWaitingIssues('spec')
        .filter(
          ({ repo }) => repo.toLowerCase() === deps.repo.repo.toLowerCase(),
        )
        .map(({ id }) => id)

/**
 * Moves the first spec with work on by one step, in the order given (with
 * none given, the repo's specs oldest first). Nothing to do when every spec
 * is waiting on PRs or on the operator.
 */
export const advanceSpecs = async (
  deps: Deps,
  given: readonly number[],
): Promise<JobResult> => {
  for (const id of specsToSurvey(deps, given)) {
    // Read afresh: the operator may have moved it since the tick picked it.
    const spec = deps.store.getIssue(id)
    if (
      spec?.status !== 'spec' ||
      spec.repo.toLowerCase() !== deps.repo.repo.toLowerCase()
    ) {
      continue
    }
    const survey = surveyQueue(deps.store.listSpecChildren(id))
    let result: JobResult = 'nothing-to-do'
    switch (survey.mode) {
      case 'decompose':
        report(deps, spec, 'no children yet. Decomposing.')
        result = await decompose(deps, spec)
        break
      case 'implement':
        report(
          deps,
          spec,
          `building ${formatIssueId(survey.ticket)} (${survey.queued} queued, ${survey.parked} parked).`,
        )
        result = await buildSpecTicket(deps, spec, survey.ticket)
        break
      case 'drained':
        if (finish(deps, spec)) {
          report(deps, spec, 'every child is done. Moved the spec to done.')
        }
        break
      case 'waiting':
        report(
          deps,
          spec,
          survey.parked > 0
            ? `nothing buildable (${survey.queued} queued). ${survey.parked} child(ren) parked for a person: set one back to \`queued\` on the dashboard to put it back in the queue.`
            : `nothing buildable until the children in progress or in review move on (${survey.queued} queued).`,
        )
        break
    }
    // A claim lost to the operator is no step taken: try the next spec.
    if (result !== 'nothing-to-do') return result
  }
  return 'nothing-to-do'
}
