import * as fs from 'node:fs'
import * as path from 'node:path'

import * as sandcastle from '@ai-hero/sandcastle'

// What every factory agent script shares. The factory (factory/agent.ts)
// starts these scripts with the job's worktree as their working directory and
// sets the environment they read here.

export const required = (name: string): string => {
  const value = process.env[name]
  if (!value) {
    console.error(`Missing required env var: ${name}`)
    process.exit(1)
  }
  return value
}

/**
 * The `{{KEY}}` values for the prompt: where the job's run dir is, the port
 * its dev server must use, and the repo's commands and extra instructions,
 * resolved by the factory.
 */
export const factoryPromptArgs = (): Record<string, string> => ({
  ...(JSON.parse(process.env.FACTORY_PROMPT_ARGS ?? '{}') as Record<
    string,
    string
  >),
  RUN_DIR: required('RUN_DIR'),
  PORT: required('PORT'),
  APP_URL: required('APP_URL'),
})

// The one agent every factory job runs, on the repo's model. It authenticates
// with CLAUDE_CODE_OAUTH_TOKEN when that is set, and otherwise with your own
// `claude` login on this machine. Sandcastle runs it with its permission
// checks skipped, so it can use any tool.
export const claudeAgent = () => {
  const token = process.env.CLAUDE_CODE_OAUTH_TOKEN
  return sandcastle.claudeCode(required('FACTORY_MODEL'), {
    env: token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {},
  })
}

/** Writes a script's structured output into the run dir, where the factory reads it. */
export const writeJson = (name: string, value: unknown): void => {
  fs.writeFileSync(
    path.join(required('RUN_DIR'), name),
    `${JSON.stringify(value, null, 2)}\n`,
  )
}
