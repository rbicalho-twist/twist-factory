import { attachFlags } from '../gh'
import { LABEL } from '../labels'
import { run } from '../shell'
import { git, readRunFile, writeRunFile, type Workspace } from '../workspace'
import type { Deps } from './context'

// The end of every build: check the agent committed, push, open the draft
// pull request, hand it to the reviewer. None of it runs anything the agent
// wrote: it reads the agent's summary as text and hands it to `gh`.

const PUSH_TIMEOUT_MS = 5 * 60_000

/** No commit means no pull request, and the job fails rather than shipping an empty one. */
export const checkCommitted = async (
  ws: Workspace,
  base: string,
): Promise<void> => {
  const commits = Number.parseInt(
    await git(ws, 'rev-list', '--count', `${base}..HEAD`),
    10,
  )
  const dirty = await git(ws, 'status', '--porcelain')
  if (commits === 0) {
    throw new Error(`The agent finished without committing anything.\n${dirty}`)
  }
  if (dirty !== '') {
    throw new Error(
      `The agent left uncommitted changes. The PR would not contain them.\n${dirty}`,
    )
  }
  ws.log.line(await git(ws, 'log', '--oneline', `${base}..HEAD`))
}

/** Your git credentials push; hooks are off, so nothing the agent wrote runs while they do. Never forced. */
export const pushBranch = async (
  ws: Workspace,
  branch: string,
): Promise<void> => {
  await run(
    'git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      'push',
      'origin',
      `HEAD:refs/heads/${branch}`,
    ],
    { cwd: ws.workDir, log: ws.log, timeoutMs: PUSH_TIMEOUT_MS },
  )
}

export type DraftPr = {
  /** The branch the PR merges into: the repo's default branch. */
  readonly base: string
  readonly title: string
  readonly branch: string
  readonly fallbackBody: string
  readonly footer: readonly string[]
}

/** Opens the draft PR from the agent's pr-body.md, with its screenshots attached. Returns its URL. */
export const openDraftPr = async (
  deps: Deps,
  ws: Workspace,
  pr: DraftPr,
): Promise<string> => {
  const body = readRunFile(ws, 'pr-body.md').trim() || pr.fallbackBody
  writeRunFile(
    ws,
    'pr-body.final.md',
    [body, '', '---', '', ...pr.footer].join('\n'),
  )
  const output = await deps.gh.text([
    'pr',
    'create',
    '--draft',
    '--base',
    pr.base,
    '--head',
    pr.branch,
    '--title',
    pr.title,
    '--body-file',
    `${ws.runDir}/pr-body.final.md`,
    // Uploads each screenshot and swaps its path in the body for its URL.
    ...attachFlags(ws.evidenceDir),
  ])
  const url = output.trim().split('\n').at(-1) ?? ''
  ws.log.line(`Opened ${url}`)
  return url
}

export const handToReviewer = async (deps: Deps, pr: string): Promise<void> => {
  await deps.gh.labels({ kind: 'pr', number: pr }, { add: [LABEL.review] })
}
