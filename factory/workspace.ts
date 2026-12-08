import * as fs from 'node:fs'
import * as path from 'node:path'

import type { Clone } from './clone'
import type { RepoConfig } from './repo-config'
import type { Settings } from './settings'
import { createLog, run, type Log } from './shell'
import type { ItemRef, JobKind, JobStatus, Store } from './store/store'

// Each job gets two directories under the factory home:
//
//   runs/<id>/  the job's inputs and outputs: ticket.md, pr-body.md, the
//               agent's screenshots in evidence/, and log.txt. Kept.
//   work/<id>/  a git worktree of the repo's clone, with its own
//               node_modules. Removed when the job succeeds; kept for three
//               days when it fails, so you can look at what the agent left.
//
// The job is recorded in the store from the moment its workspace exists:
// every `log.line` becomes one of its events.

export type Workspace = {
  readonly id: string
  readonly stamp: string
  readonly repo: string
  readonly runDir: string
  readonly workDir: string
  readonly evidenceDir: string
  readonly log: Log
  /** Epoch ms. Every command in the job shares this budget. */
  readonly deadline: number
  /** Records the job's end in the store. */
  readonly finish: (status: JobStatus, outcome: string) => void
}

const KEEP_FAILED_MS = 3 * 24 * 60 * 60_000

const stampOf = (date: Date): string =>
  date
    .toISOString()
    .replace(/[-:]/gu, '')
    .replace(/\..*$/u, '')
    .replace('T', '-')

const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-|-$/gu, '')

export type JobSpec = {
  readonly repo: string
  readonly kind: JobKind
  readonly items: readonly ItemRef[]
  /** Names the job in its id, e.g. `implement-12`. */
  readonly name: string
  readonly timeoutMinutes: number
}

export const createWorkspace = (
  settings: Settings,
  store: Store,
  job: JobSpec,
): Workspace => {
  const stamp = stampOf(new Date())
  const id = `${stamp}-${slug(job.repo)}-${slug(job.name)}`
  const runDir = path.join(settings.home, 'runs', id)
  const evidenceDir = path.join(runDir, 'evidence')
  fs.mkdirSync(evidenceDir, { recursive: true })
  store.startJob({
    id,
    repo: job.repo,
    kind: job.kind,
    items: job.items,
    runDir,
  })
  return {
    id,
    stamp,
    repo: job.repo,
    runDir,
    workDir: path.join(settings.home, 'work', id),
    evidenceDir,
    log: createLog(path.join(runDir, 'log.txt'), (text, level) =>
      store.recordEvent(id, level, text),
    ),
    deadline: Date.now() + job.timeoutMinutes * 60_000,
    finish: (status, outcome) => store.finishJob(id, { status, outcome }),
  }
}

export const remainingMs = (ws: Workspace): number => ws.deadline - Date.now()

export const runFile = (ws: Workspace, name: string): string =>
  path.join(ws.runDir, name)

export const readRunFile = (ws: Workspace, name: string): string => {
  const file = runFile(ws, name)
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

export const writeRunFile = (ws: Workspace, name: string, text: string): void =>
  fs.writeFileSync(runFile(ws, name), text)

/** Runs a command line from the repo config in the worktree. */
export const shellInWorktree = (ws: Workspace, command: string) =>
  run('/bin/sh', ['-c', command], {
    cwd: ws.workDir,
    log: ws.log,
    timeoutMs: remainingMs(ws),
  })

export const git = async (ws: Workspace, ...args: string[]): Promise<string> =>
  (
    await run('git', args, { cwd: ws.workDir, timeoutMs: remainingMs(ws) })
  ).stdout.trim()

/** Adds the job's worktree, detached at `ref` in the clone, installs and checks the hook. */
export const prepareWorktree = async (
  ws: Workspace,
  clone: Clone,
  config: RepoConfig,
  ref: string,
): Promise<void> => {
  ws.log.line(`Preparing ${ws.workDir} at ${ref}`)
  await run('git', ['worktree', 'add', '--detach', ws.workDir, ref], {
    cwd: clone.dir,
    log: ws.log,
    timeoutMs: remainingMs(ws),
  })
  ws.log.line(`Installing: ${config.install}`)
  await shellInWorktree(ws, config.install)
  try {
    await shellInWorktree(ws, config.hookCheck)
  } catch {
    throw new Error(
      `The pre-commit hook is not installed: \`${config.hookCheck}\` failed. The agent's commits would skip it.`,
    )
  }
}

const removeDir = async (dir: string): Promise<void> => {
  // A worktree's .git file names its clone; removing through git tidies the
  // clone's bookkeeping too.
  const gitFile = path.join(dir, '.git')
  const match = fs.existsSync(gitFile)
    ? fs
        .readFileSync(gitFile, 'utf8')
        .match(/^gitdir: (.+)\/\.git\/worktrees\//mu)
    : null
  if (match) {
    const removed = await run('git', ['worktree', 'remove', '--force', dir], {
      cwd: match[1],
    }).then(
      () => true,
      () => false,
    )
    if (removed) return
  }
  fs.rmSync(dir, { recursive: true, force: true })
}

/** Removes the worktree when the job succeeded; keeps it for three days when it did not. */
export const cleanUpWorktree = async (
  ws: Workspace,
  succeeded: boolean,
): Promise<void> => {
  if (!fs.existsSync(ws.workDir)) return
  if (succeeded) return removeDir(ws.workDir)
  ws.log.line(`Kept the worktree for three days: ${ws.workDir}`)
}

/** Removes the worktrees failed jobs left behind, once they are three days old. */
export const pruneOldWorktrees = async (settings: Settings): Promise<void> => {
  const workRoot = path.join(settings.home, 'work')
  for (const dir of subdirs(workRoot)) {
    if (Date.now() - fs.statSync(dir).mtimeMs > KEEP_FAILED_MS) {
      await removeDir(dir)
    }
  }
  for (const owner of subdirs(path.join(settings.home, 'clones'))) {
    for (const clone of subdirs(owner)) {
      await run('git', ['worktree', 'prune'], { cwd: clone }).catch(
        () => undefined,
      )
    }
  }
}

const subdirs = (dir: string): string[] =>
  fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(dir, entry.name))
    : []
