import { attempt } from '../gh'
import { LABEL } from '../labels'
import { renderTicket, type Issue } from '../ticket'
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
  status,
  type Deps,
} from './context'
import { checkCommitted, handToReviewer, openDraftPr, pushBranch } from './ship'

// One ticket from a spec's queue. Like the one-off implementer, with the one
// difference that makes it a queue: it closes the ticket it shipped, which is
// what moves the frontier on. A ticket it could not ship stays open, parked
// with `agent:blocked`, so the queue skips it rather than rebuilding it.

export const SPEC_TICKET_TIMEOUT_MINUTES = 60

type SpecTicket = {
  readonly spec: number
  readonly ticket: number
  readonly branch: string
  prUrl?: string
  handedOff?: boolean
}

/** A spec issue as the agent reads it. */
export const viewSpec = (deps: Deps, spec: number): Promise<string> =>
  deps.gh.text([
    'issue',
    'view',
    String(spec),
    '--json',
    'title,body',
    '--jq',
    `"# Spec: " + .title + "\\n\\n" + .body`,
  ])

const build = async (deps: Deps, ws: Workspace, job: SpecTicket) => {
  const prepared = await prepareDefaultBranch(deps, ws)
  const ticket = await deps.gh.json<Issue>([
    'issue',
    'view',
    String(job.ticket),
    '--json',
    'number,title,body,comments',
  ])
  writeRunFile(ws, 'ticket.md', renderTicket(ticket))
  writeRunFile(ws, 'spec.md', await viewSpec(deps, job.spec))
  const base = await git(ws, 'rev-parse', 'HEAD')
  await runRepoAgent(deps, ws, prepared, 'implement-spec/build.ts')
  await checkCommitted(ws, base)
  await pushBranch(ws, job.branch)
  job.prUrl = await openDraftPr(deps, ws, {
    base: prepared.clone.defaultBranch,
    title: ticket.title,
    branch: job.branch,
    fallbackBody: "Built by the factory's implement-spec chain.",
    footer: [
      `Closes #${job.ticket}. Part of spec #${job.spec}.`,
      `Built unattended ${jobRef(deps, ws)}; nobody has read it yet.`,
    ],
  })
  await handToReviewer(deps, job.prUrl)
  job.handedOff = true
}

const closeShipped = async (deps: Deps, ws: Workspace, job: SpecTicket) => {
  const handoff = job.handedOff
    ? ''
    : ' The hand-off to the reviewer failed: add `agent:review` to the pull request.'
  await deps.gh.text([
    'issue',
    'close',
    String(job.ticket),
    '--comment',
    status(
      `Built and opened as a draft PR, ${job.prUrl}, from \`${job.branch}\`, ${jobRef(deps, ws)}. Closing so the queue moves on; the pull request is where the review happens.${handoff}`,
    ),
  ])
}

const park = async (deps: Deps, ws: Workspace, job: SpecTicket) => {
  const target = { kind: 'issue', number: job.ticket } as const
  await deps.gh.labels(target, { add: [LABEL.blocked] })
  await deps.gh.comment(
    target,
    status(
      `The chain could not finish this one (**failure**) ${jobRef(deps, ws)}. Left open and labelled for a person. The queue will skip past it. Take \`agent:blocked\` off to put it back in the queue.${logTail(ws)}\n\n`,
    ),
  )
}

/** Builds a spec's frontier ticket and closes it once its PR is open. Returns whether it shipped and was handed to the reviewer. */
export const buildSpecTicket = async (
  deps: Deps,
  queued: { readonly spec: number; readonly ticket: number },
): Promise<boolean> => {
  const ws = createWorkspace(deps.settings, deps.store, {
    repo: deps.repo.repo,
    kind: 'spec',
    items: [{ issue: queued.spec }, { issue: queued.ticket }],
    name: `spec-${queued.spec}-ticket-${queued.ticket}`,
    timeoutMinutes: SPEC_TICKET_TIMEOUT_MINUTES,
  })
  ws.log.line(
    `Starting: spec ${deps.repo.repo}#${queued.spec}, ticket #${queued.ticket}, as job ${ws.id}`,
  )
  const job: SpecTicket = {
    ...queued,
    branch: `agent/spec-${queued.spec}-ticket-${queued.ticket}-${ws.stamp}`,
  }
  const target = { kind: 'issue', number: job.ticket } as const
  let ended: { status: 'succeeded' | 'blocked' | 'failed'; outcome: string }
  try {
    // Claiming it first is what stops the next tick picking the same ticket.
    await deps.gh.labels(target, {
      remove: [LABEL.queued],
      add: [LABEL.inProgress],
    })
    await deps.gh.comment(target, status(`Building ${jobRef(deps, ws)}.`))
    await build(deps, ws, job)
    ended = { status: 'succeeded', outcome: `Opened ${job.prUrl}` }
  } catch (error) {
    ended = noteFailure(deps, ws, error)
  }
  await attempt(ws.log, 'Removing in-progress', () =>
    deps.gh.labels(target, { remove: [LABEL.inProgress] }),
  )
  const shipped = job.prUrl !== undefined
  await attempt(
    ws.log,
    shipped ? 'Closing the ticket' : 'Parking the ticket',
    () => (shipped ? closeShipped(deps, ws, job) : park(deps, ws, job)),
  )
  const succeeded = shipped && job.handedOff === true
  await cleanUpWorktree(ws, succeeded)
  ws.log.line(`Finished: ${ended.status}. ${ended.outcome}`)
  ws.finish(ended.status, ended.outcome)
  return succeeded
}
