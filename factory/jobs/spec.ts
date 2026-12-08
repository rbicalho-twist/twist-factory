import * as fs from 'node:fs'

import { attachFlags, attempt } from '../gh'
import { createSpecLabel, LABEL, specLabel } from '../labels'
import { say } from '../shell'
import { surveyQueue, type QueueIssue } from '../spec-survey'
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
import { buildSpecTicket, viewSpec } from './spec-ticket'

// `agent:implement-spec` on a spec issue. Each time the daemon gets here it
// surveys the repo's specs in turn and moves the first one with work on by
// one step: decompose it into tickets if it has none, or build its frontier
// ticket. The issues are the program counter; the daemon remembers nothing
// between ticks.

export const DECOMPOSE_TIMEOUT_MINUTES = 30

type QueueJson = {
  number: number
  state: string
  body: string
  labels: { name: string }[]
}

const readQueue = async (deps: Deps, spec: number): Promise<QueueIssue[]> =>
  (
    await deps.gh.json<QueueJson[]>([
      'issue',
      'list',
      '--state',
      'all',
      '--label',
      specLabel(spec),
      '--limit',
      '100',
      '--json',
      'number,state,labels,body',
    ])
  ).map((issue) => ({
    ...issue,
    labels: issue.labels.map(({ name }) => name),
  }))

type Ticket = {
  title: string
  body: string
  position: number
  shape: string
  depends_on: number[]
}

const writeQueue = async (
  deps: Deps,
  ws: Workspace,
  spec: number,
): Promise<number> => {
  const { tickets } = JSON.parse(
    fs.readFileSync(runFile(ws, 'queue.json'), 'utf8'),
  ) as { tickets: Ticket[] }
  await createSpecLabel(deps.gh, spec)
  for (const ticket of [...tickets].sort((a, b) => a.position - b.position)) {
    // `Position:` and `Depends on:` are the queue's real state: the survey
    // parses them out of the body every tick.
    const name = `ticket-${ticket.position}.md`
    writeRunFile(
      ws,
      name,
      `Part of #${spec}\n\nPosition: ${ticket.position}\nDepends on: ${ticket.depends_on.join(', ')}\nShape: ${ticket.shape}\n\n---\n\n${ticket.body}\n`,
    )
    await deps.gh.text([
      'issue',
      'create',
      '--title',
      ticket.title,
      '--body-file',
      runFile(ws, name),
      '--label',
      specLabel(spec),
      '--label',
      LABEL.queued,
      ...attachFlags(ws.evidenceDir, `${ticket.position}-`),
    ])
  }
  return tickets.length
}

const runDecompose = async (deps: Deps, ws: Workspace, spec: number) => {
  const prepared = await prepareDefaultBranch(deps, ws)
  writeRunFile(ws, 'spec.md', await viewSpec(deps, spec))
  await runRepoAgent(deps, ws, prepared, 'implement-spec/decompose.ts')
  const total = await writeQueue(deps, ws, spec)
  await deps.gh.comment(
    { kind: 'issue', number: spec },
    status(
      `Decomposed into ${total} tickets, labelled \`${specLabel(spec)}\`, ${jobRef(deps, ws)}. The factory builds them one at a time from here.`,
    ),
  )
}

/** Parked, or the next tick would decompose it again, and the one after. */
const parkSpec = async (deps: Deps, ws: Workspace, spec: number) => {
  const target = { kind: 'issue', number: spec } as const
  await deps.gh.labels(target, { add: [LABEL.blocked] })
  await deps.gh.comment(
    target,
    status(
      `Decomposing this spec **failed** ${jobRef(deps, ws)}. Labelled \`agent:blocked\`. Close any tickets it did write, then take \`agent:blocked\` off to retry.${logTail(ws)}\n\n`,
    ),
  )
}

/** Decomposes a spec into its queue. Returns whether it did. */
const decompose = async (deps: Deps, spec: number): Promise<boolean> => {
  const ws = createWorkspace(deps.settings, deps.store, {
    repo: deps.repo.repo,
    kind: 'spec',
    items: [{ issue: spec }],
    name: `decompose-${spec}`,
    timeoutMinutes: DECOMPOSE_TIMEOUT_MINUTES,
  })
  ws.log.line(`Starting: decompose ${deps.repo.repo}#${spec} as job ${ws.id}`)
  const target = { kind: 'issue', number: spec } as const
  let ended: { status: 'succeeded' | 'blocked' | 'failed'; outcome: string }
  try {
    await deps.gh.labels(target, { add: [LABEL.inProgress] })
    await runDecompose(deps, ws, spec)
    ended = { status: 'succeeded', outcome: `Decomposed #${spec}` }
  } catch (error) {
    ended = noteFailure(deps, ws, error)
    await attempt(ws.log, 'Parking the spec', () => parkSpec(deps, ws, spec))
  }
  await attempt(ws.log, 'Removing in-progress', () =>
    deps.gh.labels(target, { remove: [LABEL.inProgress] }),
  )
  await cleanUpWorktree(ws, ended.status === 'succeeded')
  ws.log.line(`Finished: ${ended.status}. ${ended.outcome}`)
  ws.finish(ended.status, ended.outcome)
  return ended.status === 'succeeded'
}

const lastSurvey = new Map<string, string>()

/** Says what a spec's survey found, once, not every tick. */
const report = (deps: Deps, spec: number, text: string): void => {
  const key = `${deps.repo.repo.toLowerCase()}#${spec}`
  if (lastSurvey.get(key) === text) return
  lastSurvey.set(key, text)
  const message = `Spec ${deps.repo.repo}#${spec}: ${text}`
  say(message)
  deps.store.recordEvent(null, 'info', message)
}

/**
 * Moves the first spec with work on by one step, in the order given.
 * Nothing to do when every queue is drained or parked.
 */
export const advanceSpecs = async (
  deps: Deps,
  specs: readonly number[],
): Promise<JobResult> => {
  for (const spec of specs) {
    const survey = surveyQueue(await readQueue(deps, spec))
    if (survey.mode === 'decompose') {
      report(deps, spec, 'no queue yet. Decomposing.')
      return (await decompose(deps, spec)) ? 'succeeded' : 'failed'
    }
    if (survey.mode === 'implement') {
      report(
        deps,
        spec,
        `building #${survey.ticket} (${survey.remaining} open, ${survey.parked} parked).`,
      )
      const shipped = await buildSpecTicket(deps, {
        spec,
        ticket: survey.ticket,
      })
      return shipped ? 'succeeded' : 'failed'
    }
    report(
      deps,
      spec,
      survey.parked > 0
        ? `nothing buildable. ${survey.parked} ticket(s) parked for a person: take \`agent:blocked\` off one to put it back in the queue.`
        : 'the queue is drained.',
    )
  }
  return 'nothing-to-do'
}
