import * as fs from 'node:fs'
import * as path from 'node:path'

import { describe, expect, it } from 'vitest'

import { promptArgs, resolveRepoConfig } from '../repo-config'

// Every prompt is generic: each `{{KEY}}` in it is one the factory fills,
// from the repo's resolved config or the agent's environment, and each one
// ends with the repo's extra instructions.

const PROMPTS = [
  'implement/prompt.md',
  'review/prompt.md',
  'explore/prompt.md',
  'implement-spec/decompose-prompt.md',
  'implement-spec/build-prompt.md',
]

/** Set by `factoryPromptArgs` from the agent's environment, or by the review script. */
const FROM_ENV = ['RUN_DIR', 'PORT', 'APP_URL']
const REVIEW_ONLY = ['PR_NUMBER', 'BRANCH', 'BASE_REF']

const supplied = new Set([
  ...Object.keys(
    promptArgs(
      resolveRepoConfig(
        {
          repo: 'acme/web',
          overrides: {},
          extraInstructions: null,
          model: null,
        },
        null,
      ),
      { port: 1, agentBrowserGuide: '/guide.md' },
    ),
  ),
  ...FROM_ENV,
])

const read = (prompt: string): string =>
  fs.readFileSync(path.join(import.meta.dirname, prompt), 'utf8')

describe.each(PROMPTS)('%s', (prompt) => {
  const text = read(prompt)

  it('uses only the {{KEY}}s the factory fills', () => {
    const keys = [...text.matchAll(/\{\{\s*([A-Z_]+)\s*\}\}/gu)].map(
      ([, name]) => name,
    )
    const extra = prompt.startsWith('review/') ? REVIEW_ONLY : []
    const unknown = keys.filter(
      (name) => !supplied.has(name) && !extra.includes(name),
    )
    expect(unknown).toEqual([])
  })

  it("takes the repo's commands from its config", () => {
    expect(text).toContain('{{INSTALL_COMMAND}}')
    expect(text).toContain('{{DEV_SERVER_COMMAND}}')
    expect(text).toContain('{{STANDARDS_FILE}}')
    expect(text).toContain('{{AGENT_BROWSER_GUIDE}}')
  })

  it("ends with the repo's extra instructions", () => {
    expect(text.trimEnd().endsWith('{{EXTRA_INSTRUCTIONS}}')).toBe(true)
  })

  it('names no hardcoded command or port', () => {
    expect(text).not.toMatch(/npm (run|test|ci)|localhost:\d|5173/u)
  })
})
