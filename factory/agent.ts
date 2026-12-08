import * as fs from 'node:fs'
import * as net from 'node:net'
import * as path from 'node:path'

import type { Settings } from './settings'
import { run } from './shell'
import { remainingMs, type Workspace } from './workspace'

// Runs one of the Sandcastle scripts in factory/agent-workflows/, from the
// factory's own checkout, with the job's worktree as its working directory.
// The agent runs as you, on your machine, with no sandbox.
//
// What follows is a speed bump, not a security boundary: the agent starts
// with no GitHub token in its environment, a `gh` that is logged out, and a
// `git` that cannot push. An agent that wanders into `gh issue close` or
// `git push` fails instead of succeeding. Anything that really wants your
// credentials can still read them from your keychain.

export type AgentScript =
  | 'implement/implement.ts'
  | 'review/review.ts'
  | 'explore/explore.ts'
  | 'implement-spec/decompose.ts'
  | 'implement-spec/build.ts'

/** The skills every agent gets from the factory, whatever the repo ships. */
export const FACTORY_SKILLS = ['pr', 'code-review'] as const

const TOKEN_VARS = [
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN',
  'GH_REPO',
]

const BOT = 'agent-factory[bot]'
const BOT_EMAIL = 'agent-factory[bot]@users.noreply.github.com'

export type AgentEnvInput = {
  readonly ghConfigDir: string
  readonly runDir: string
  readonly port: number
  readonly jobId: string
  readonly extra?: Readonly<Record<string, string>>
}

type Env = Record<string, string | undefined>

export const agentEnv = (base: Readonly<Env>, input: AgentEnvInput): Env => {
  const env: Env = { ...base }
  for (const name of TOKEN_VARS) delete env[name]
  return {
    ...env,
    GH_CONFIG_DIR: input.ghConfigDir,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '/usr/bin/false',
    SSH_ASKPASS: '/usr/bin/false',
    GIT_SSH_COMMAND: '/usr/bin/false',
    // An empty credential.helper clears the list, keychain and the clone's
    // `gh auth git-credential` included.
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'credential.helper',
    GIT_CONFIG_VALUE_0: '',
    GIT_AUTHOR_NAME: BOT,
    GIT_AUTHOR_EMAIL: BOT_EMAIL,
    GIT_COMMITTER_NAME: BOT,
    GIT_COMMITTER_EMAIL: BOT_EMAIL,
    OUTPUT_DIR: input.runDir,
    RUN_DIR: input.runDir,
    PORT: String(input.port),
    APP_URL: `http://localhost:${input.port}`,
    // Each job's browser is its own, so two jobs never share a page.
    AGENT_BROWSER_SESSION: input.jobId,
    ...input.extra,
  }
}

export type SkillLinks = {
  /** Where the factory's skills live: `<root>/.agents/skills`. */
  readonly skillsRoot: string
  readonly worktree: string
  /** The clone's `.git/info/exclude`, which every worktree of it shares. */
  readonly excludeFile: string
  readonly skills?: readonly string[]
}

/**
 * Symlinks the factory's skills into the worktree's `.claude/skills/`, where
 * Claude Code finds them, and lists each in the clone's exclude file so no
 * agent commit picks them up. A skill the repo already has is left alone.
 * Returns the skills it linked.
 */
export const linkSkills = (links: SkillLinks): string[] => {
  const target = path.join(links.worktree, '.claude', 'skills')
  fs.mkdirSync(target, { recursive: true })
  const linked: string[] = []
  for (const skill of links.skills ?? FACTORY_SKILLS) {
    const link = path.join(target, skill)
    if (fs.existsSync(link) || isLink(link)) continue
    fs.symlinkSync(path.join(links.skillsRoot, skill), link, 'dir')
    linked.push(skill)
  }
  excludeOnce(
    links.excludeFile,
    linked.map((skill) => `/.claude/skills/${skill}`),
  )
  return linked
}

const isLink = (file: string): boolean => {
  try {
    return fs.lstatSync(file).isSymbolicLink()
  } catch {
    return false
  }
}

const excludeOnce = (file: string, entries: readonly string[]): void => {
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const lines = new Set(existing.split('\n'))
  const missing = entries.filter((entry) => !lines.has(entry))
  if (missing.length === 0) return
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const separator = existing === '' || existing.endsWith('\n') ? '' : '\n'
  fs.appendFileSync(file, `${separator}${missing.join('\n')}\n`)
}

/** A port nothing is listening on, for the agent's dev server. */
export const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })

export type AgentRun = {
  readonly script: AgentScript
  readonly port: number
  readonly model: string
  /** The clone's `.git/info/exclude`. */
  readonly excludeFile: string
  /** `{{KEY}}` values for the prompt, on top of RUN_DIR, PORT and APP_URL. */
  readonly promptArgs: Readonly<Record<string, string>>
  readonly extra?: Readonly<Record<string, string>>
}

export const runAgent = async (
  settings: Settings,
  ws: Workspace,
  agent: AgentRun,
): Promise<void> => {
  const ghConfigDir = path.join(settings.home, 'agent-gh-config')
  fs.mkdirSync(ghConfigDir, { recursive: true })
  const linked = linkSkills({
    skillsRoot: path.join(settings.root, '.agents', 'skills'),
    worktree: ws.workDir,
    excludeFile: agent.excludeFile,
  })
  ws.log.line(
    `Running ${agent.script} with ${agent.model}; the app's port is ${agent.port}. Linked skills: ${linked.join(', ') || 'none'}`,
  )
  await run(
    path.join(settings.root, 'node_modules', '.bin', 'tsx'),
    [path.join(settings.root, 'factory', 'agent-workflows', agent.script)],
    {
      cwd: ws.workDir,
      env: agentEnv(process.env, {
        ghConfigDir,
        runDir: ws.runDir,
        port: agent.port,
        jobId: ws.id,
        extra: {
          FACTORY_MODEL: agent.model,
          FACTORY_PROMPT_ARGS: JSON.stringify(agent.promptArgs),
          ...agent.extra,
        },
      }) as NodeJS.ProcessEnv,
      log: ws.log,
      timeoutMs: remainingMs(ws),
    },
  )
}
