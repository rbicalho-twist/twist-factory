import type { RepoOverrides, RepoRecord } from './store/types'

// What the factory runs in a repo's worktree: install, the hook check, the
// checks, the dev server. Our repos share a stack, so the defaults cover
// them; a registry entry replaces any one command for a repo that differs.
// The repo's package.json is read from its default branch, never from a PR
// branch, so a pull request cannot change the commands it is checked with.

export const DEFAULT_MODEL = 'claude-opus-5-5'

export type PackageJson = {
  readonly dependencies?: Readonly<Record<string, string>>
  readonly devDependencies?: Readonly<Record<string, string>>
}

export type RepoConfig = {
  readonly repo: string
  readonly install: string
  readonly hookCheck: string
  readonly test: string
  readonly build: string
  /** Contains `{{PORT}}`; see `renderPort`. */
  readonly devServer: string
  /** Contains `{{PORT}}`; see `renderPort`. */
  readonly appUrl: string
  readonly standardsFile: string
  /** Empty when the repo has none. */
  readonly extraInstructions: string
  readonly model: string
}

type Entry = Pick<
  RepoRecord,
  'repo' | 'overrides' | 'extraInstructions' | 'model'
>

const DEFAULTS = {
  install: 'npm ci --no-audit --no-fund',
  // `npm ci` runs husky, which points git at .husky/_. Without it the
  // agent's commits would skip the hook and nobody would notice.
  hookCheck: 'test "$(git config core.hooksPath)" = .husky/_',
  test: 'npm test',
  build: 'npm run build',
} as const

const NEXT_DEV = 'npm run dev -- --port {{PORT}}'
// Vite moves to the next free port when its own is taken; --strictPort makes
// it fail instead, so the agent never screenshots someone else's app.
const VITE_DEV = 'npm run dev -- --port {{PORT}} --strictPort'

const hasDependency = (pkg: PackageJson | null, name: string): boolean =>
  Boolean(pkg?.dependencies?.[name] ?? pkg?.devDependencies?.[name])

const defaultDevServer = (pkg: PackageJson | null): string => {
  if (hasDependency(pkg, 'next')) return NEXT_DEV
  if (hasDependency(pkg, 'vite')) return VITE_DEV
  return NEXT_DEV
}

const pick = (
  overrides: RepoOverrides,
  field: keyof RepoOverrides,
  fallback: string,
): string => {
  const value = overrides[field]?.trim()
  return value ? value : fallback
}

export const resolveRepoConfig = (
  entry: Entry,
  pkg: PackageJson | null,
): RepoConfig => ({
  repo: entry.repo,
  install: pick(entry.overrides, 'install', DEFAULTS.install),
  hookCheck: pick(entry.overrides, 'hookCheck', DEFAULTS.hookCheck),
  test: pick(entry.overrides, 'test', DEFAULTS.test),
  build: pick(entry.overrides, 'build', DEFAULTS.build),
  devServer: pick(entry.overrides, 'devServer', defaultDevServer(pkg)),
  appUrl: 'http://localhost:{{PORT}}',
  standardsFile: 'CODING_STANDARDS.md',
  extraInstructions: entry.extraInstructions?.trim() ?? '',
  model: entry.model?.trim() || DEFAULT_MODEL,
})

/** Puts the job's port into a command or URL from the config. */
export const renderPort = (text: string, port: number): string =>
  text.replace(/\{\{\s*PORT\s*\}\}/gu, String(port))

/**
 * The `{{KEY}}` values every prompt gets from the repo's config, with the
 * job's port already in place. RUN_DIR, PORT and APP_URL come from the
 * agent's environment.
 */
export const promptArgs = (
  config: RepoConfig,
  job: { readonly port: number; readonly agentBrowserGuide: string },
): Record<string, string> => ({
  INSTALL_COMMAND: config.install,
  TEST_COMMAND: config.test,
  BUILD_COMMAND: config.build,
  DEV_SERVER_COMMAND: renderPort(config.devServer, job.port),
  STANDARDS_FILE: config.standardsFile,
  AGENT_BROWSER_GUIDE: job.agentBrowserGuide,
  EXTRA_INSTRUCTIONS: config.extraInstructions
    ? `## Instructions for this repo\n\n${config.extraInstructions}\n`
    : '',
})
