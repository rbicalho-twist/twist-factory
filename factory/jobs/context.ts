import * as fs from 'node:fs'
import * as path from 'node:path'

import { freePort, runAgent, type AgentScript } from '../agent'
import { ensureClone, readDefaultPackageJson, type Clone } from '../clone'
import { errorText, type Gh } from '../gh'
import { failureDetails } from '../log-tail'
import { promptArgs, resolveRepoConfig, type RepoConfig } from '../repo-config'
import type { Settings } from '../settings'
import type { RepoRecord, Store } from '../store/store'
import { STATUS_MARKER } from '../ticket'
import { prepareWorktree, type Workspace } from '../workspace'

export type Deps = {
  readonly settings: Settings
  readonly store: Store
  /** The repo the job works, as registered. */
  readonly repo: RepoRecord
  /** `gh`, pointed at that repo. */
  readonly gh: Gh
  /** True once Ctrl-C or SIGTERM arrived. The job finishes its cleanup and the factory exits. */
  readonly stopping: () => boolean
}

/** Where a job ran: the machine and the job id, which names its run dir. */
export const jobRef = (deps: Deps, ws: Workspace): string =>
  `on \`${deps.settings.hostname}\`, job \`${ws.id}\``

/** A factory status line. The marker keeps it out of every later agent's ticket. */
export const status = (text: string): string => `${text} ${STATUS_MARKER}`

export const logTail = (ws: Workspace): string =>
  fs.existsSync(ws.log.file)
    ? failureDetails(fs.readFileSync(ws.log.file, 'utf8'))
    : ''

/** The factory's agent-browser guide, which every prompt points to. */
export const agentBrowserGuide = (settings: Settings): string =>
  path.join(settings.root, 'factory', 'docs', 'agent-browser.md')

export type PreparedRepo = {
  readonly clone: Clone
  readonly config: RepoConfig
}

/** Fetches the repo's clone and resolves its commands from the default branch's package.json. */
export const prepareRepo = async (
  deps: Deps,
  ws: Workspace,
): Promise<PreparedRepo> => {
  const clone = await ensureClone(deps.settings, deps.repo.repo, ws.log)
  const config = resolveRepoConfig(
    deps.repo,
    await readDefaultPackageJson(clone),
  )
  ws.log.line(
    [
      `Commands for ${config.repo} (${clone.defaultBranch}):`,
      `install \`${config.install}\``,
      `hook check \`${config.hookCheck}\``,
      `checks \`${config.test}\`, \`${config.build}\``,
      `dev server \`${config.devServer}\``,
      `model ${config.model}`,
    ].join(' '),
  )
  return { clone, config }
}

/**
 * How a job run ended, as the daemon sees it. `nothing-to-do` means the job
 * found no work once it looked (an empty explore batch, a drained spec), so
 * the daemon idles instead of polling again at once.
 */
export type JobResult = 'succeeded' | 'failed' | 'nothing-to-do'

/** Ends the job between steps once Ctrl-C has been pressed. */
export const stopIfStopping = (deps: Deps): void => {
  if (deps.stopping()) throw new Error('Stopped.')
}

/** Fetches the repo and adds the job's worktree at the tip of its default branch. */
export const prepareDefaultBranch = async (
  deps: Deps,
  ws: Workspace,
): Promise<PreparedRepo> => {
  const prepared = await prepareRepo(deps, ws)
  stopIfStopping(deps)
  const { clone, config } = prepared
  await prepareWorktree(ws, clone, config, `origin/${clone.defaultBranch}`)
  stopIfStopping(deps)
  return prepared
}

/** Runs one agent script in the job's worktree, on its own port, with the repo's commands in its prompt. */
export const runRepoAgent = async (
  deps: Deps,
  ws: Workspace,
  { clone, config }: PreparedRepo,
  script: AgentScript,
  extra?: Readonly<Record<string, string>>,
): Promise<void> => {
  const port = await freePort()
  await runAgent(deps.settings, ws, {
    script,
    port,
    model: config.model,
    excludeFile: clone.excludeFile,
    promptArgs: promptArgs(config, {
      port,
      agentBrowserGuide: agentBrowserGuide(deps.settings),
    }),
    extra,
  })
  stopIfStopping(deps)
}

/** How a job that threw ended: stopped by the operator, or failed. Logs it and returns the status. */
export const noteFailure = (
  deps: Deps,
  ws: Workspace,
  error: unknown,
): { status: 'blocked' | 'failed'; outcome: string } => {
  if (deps.stopping()) {
    const outcome = 'Stopped: the factory was shut down mid-run.'
    ws.log.line(outcome, 'warn')
    return { status: 'blocked', outcome }
  }
  const outcome = `Failed: ${errorText(error)}`
  ws.log.line(outcome, 'error')
  return { status: 'failed', outcome }
}
