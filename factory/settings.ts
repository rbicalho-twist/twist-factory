import * as os from 'node:os'
import * as path from 'node:path'

// Machine-wide settings, read from the environment once at startup.
//
// The factory home holds everything the factory writes:
//
//   factory.db      the store: repos, jobs, events, commands
//   factory.log     what the factory said, every line
//   daemon.log      the launchd service's stdout and stderr, crashes included
//   daemon.lock     one factory per machine
//   clones/<owner>/<name>/  the factory's own clone of each repo
//   runs/<job id>/  each job's inputs, outputs, evidence and log
//   work/<job id>/  each job's worktree
//   agent-gh-config/  the empty gh config the agents get

export type Settings = {
  /** `FACTORY_HOME`, default `~/.twist-factory`. */
  readonly home: string
  /** The twist-factory checkout. Agent scripts, prompts, skills and docs come from here. */
  readonly root: string
  readonly intervalMs: number
  /** `FACTORY_CONCURRENCY`, default 1: how many jobs the daemon runs at once. */
  readonly concurrency: number
  readonly hostname: string
  readonly dbFile: string
  readonly logFile: string
}

export const parseInterval = (raw: string | undefined): number => {
  const seconds = Number.parseInt(raw ?? '', 10)
  return (Number.isFinite(seconds) && seconds > 0 ? seconds : 30) * 1000
}

export const parseConcurrency = (raw: string | undefined): number => {
  const jobs = Number.parseInt(raw ?? '', 10)
  return Number.isFinite(jobs) && jobs > 0 ? jobs : 1
}

export const expandHome = (dir: string): string =>
  dir === '~' || dir.startsWith('~/')
    ? path.join(os.homedir(), dir.slice(1))
    : dir

/** `FACTORY_HOME`, default `~/.twist-factory`. */
export const factoryHome = (env: NodeJS.ProcessEnv = process.env): string =>
  path.resolve(expandHome(env.FACTORY_HOME || '~/.twist-factory'))

/** The store's file. The dashboard opens it without the rest of the settings. */
export const storeFile = (env: NodeJS.ProcessEnv = process.env): string =>
  path.join(factoryHome(env), 'factory.db')

export const loadSettings = (
  env: NodeJS.ProcessEnv = process.env,
): Settings => {
  const home = factoryHome(env)
  return {
    home,
    root: path.resolve(import.meta.dirname, '..'),
    intervalMs: parseInterval(env.FACTORY_INTERVAL),
    concurrency: parseConcurrency(env.FACTORY_CONCURRENCY),
    hostname: os.hostname(),
    dbFile: storeFile(env),
    logFile: path.join(home, 'factory.log'),
  }
}
