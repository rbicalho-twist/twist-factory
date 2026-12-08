import { LABEL } from './labels'
import {
  batchNumbers,
  issueRefs,
  type Item,
  type Job,
  type QueuedJob,
  type Snapshot,
} from './select'
import { implementProblem, type IssueReader } from './store/issues'
import type { CommandRecord, RepoRecord, RunJobPayload } from './store/types'

// The dashboard's "run this job now": a `run-job` row in the store's
// commands table. Each tick the daemon reads the pending ones and sorts them
// here into jobs to run ahead of the labels, and commands it refuses, each
// with the reason it records on the command. A command waits in the queue
// while what it would work is busy. An implement command names a local
// issue (`LOC-<id>`), and is checked against the store.

export type RejectedCommand = {
  readonly commandId: number
  readonly reason: string
}

export type Triage = {
  /** Oldest first. */
  readonly queued: readonly QueuedJob[]
  readonly rejected: readonly RejectedCommand[]
}

const PAYLOAD_HELP =
  'Expected {"kind":"review","pr":<n>}, {"kind":"implement","issue":<n>}, {"kind":"explore"} or {"kind":"spec"[,"issue":<n>]}.'

const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0

const hasOnly = (value: object, ...keys: string[]): boolean =>
  Object.keys(value).every((key) => keys.includes(key))

/** Reads a command's payload, or returns undefined when it is not one. */
export const parsePayload = (payload: unknown): RunJobPayload | undefined => {
  if (typeof payload !== 'object' || payload === null) return undefined
  const fields = payload as Record<string, unknown>
  switch (fields.kind) {
    case 'review':
      return isNumber(fields.pr) && hasOnly(fields, 'kind', 'pr')
        ? { kind: 'review', pr: fields.pr }
        : undefined
    case 'implement':
      return isNumber(fields.issue) && hasOnly(fields, 'kind', 'issue')
        ? { kind: 'implement', issue: fields.issue }
        : undefined
    case 'explore':
      return hasOnly(fields, 'kind') ? { kind: 'explore' } : undefined
    case 'spec':
      if (fields.issue === undefined) {
        return hasOnly(fields, 'kind') ? { kind: 'spec' } : undefined
      }
      return isNumber(fields.issue) && hasOnly(fields, 'kind', 'issue')
        ? { kind: 'spec', issue: fields.issue }
        : undefined
    default:
      return undefined
  }
}

/**
 * Why the daemon would not move `spec` on, or null when it would. `item` is
 * the spec as an open `agent:implement-spec` issue, or undefined when it is
 * not one.
 */
export const specProblem = (
  repo: string,
  spec: number,
  item: Item | undefined,
): string | null => {
  if (!item) {
    return `${repo}#${spec} is not an open \`${LABEL.implementSpec}\` issue.`
  } else if (item.labels.includes(LABEL.blocked)) {
    return `${repo}#${spec} is parked with \`${LABEL.blocked}\`. Close any tickets it wrote, then take the label off to retry.`
  } else if (item.labels.includes(LABEL.inProgress)) {
    return `${repo}#${spec} is already in progress.`
  }
  return null
}

/** Why the daemon would not run a job for this repo, or null when it would. */
export const repoProblem = (
  name: string,
  repo: RepoRecord | undefined,
): string | null => {
  if (!repo) return `${name} is not registered.`
  if (repo.state === 'paused') return `${repo.repo} is paused.`
  if (repo.state === 'disabled') {
    return `${repo.repo} is disabled: ${repo.disabledReason ?? 'no reason recorded'}`
  }
  return null
}

const toJob = (
  repo: string,
  payload: RunJobPayload,
  specs: readonly Item[],
  getIssue: IssueReader,
): Job | string => {
  switch (payload.kind) {
    case 'review':
      return { kind: 'review', repo, item: { pr: payload.pr } }
    case 'implement':
      return (
        implementProblem(repo, payload.issue, getIssue(payload.issue)) ?? {
          kind: 'implement',
          repo,
          item: { issue: payload.issue },
        }
      )
    case 'explore':
      // The job lists its batch itself.
      return { kind: 'explore', repo, items: [] }
    case 'spec': {
      if (payload.issue === undefined) {
        return {
          kind: 'spec',
          repo,
          items: issueRefs(batchNumbers('spec', specs)),
        }
      }
      const spec = payload.issue
      const item = specs.find(({ number }) => number === spec)
      // A spec in progress is this daemon's own running spec job (startup
      // parked any other): the command waits for it, as pickJob holds it.
      const problem = specProblem(
        repo,
        spec,
        item && {
          ...item,
          labels: item.labels.filter((label) => label !== LABEL.inProgress),
        },
      )
      return problem ?? { kind: 'spec', repo, items: [{ issue: spec }] }
    }
  }
}

/**
 * Sorts pending commands into jobs to run and commands to refuse. A spec
 * command is checked against the snapshot, as the daemon would pick specs;
 * an implement command against the store.
 */
export const triageCommands = (
  commands: readonly CommandRecord[],
  repos: readonly RepoRecord[],
  snapshot: Snapshot,
  getIssue: IssueReader,
): Triage => {
  const queued: QueuedJob[] = []
  const rejected: RejectedCommand[] = []
  const byKey = new Map(
    [...snapshot].map(([name, items]) => [name.toLowerCase(), items]),
  )
  for (const command of [...commands].sort((a, b) => a.id - b.id)) {
    const reject = (reason: string) =>
      rejected.push({ commandId: command.id, reason })
    if (command.kind !== 'run-job') {
      reject(`Unknown command kind \`${command.kind}\`.`)
      continue
    }
    const repo = repos.find(
      (entry) => entry.repo.toLowerCase() === command.repo.toLowerCase(),
    )
    const problem = repoProblem(command.repo, repo)
    if (problem !== null || !repo) {
      reject(problem ?? `${command.repo} is not registered.`)
      continue
    }
    const payload = parsePayload(command.payload)
    if (!payload) {
      reject(
        `Not a run-job payload: ${JSON.stringify(command.payload)}. ${PAYLOAD_HELP}`,
      )
      continue
    }
    const specs = byKey.get(repo.repo.toLowerCase())?.spec ?? []
    const job = toJob(repo.repo, payload, specs, getIssue)
    if (typeof job === 'string') reject(job)
    else queued.push({ commandId: command.id, job })
  }
  return { queued, rejected }
}
