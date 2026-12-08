import { describe, expect, it } from 'vitest'

import {
  DEFAULT_MODEL,
  promptArgs,
  renderPort,
  resolveRepoConfig,
  type PackageJson,
} from './repo-config'

const next: PackageJson = { dependencies: { next: '16.0.0', react: '19' } }
const vite: PackageJson = { devDependencies: { vite: '8.0.0' } }

const entry = (
  fields: Partial<Parameters<typeof resolveRepoConfig>[0]> = {},
) => ({
  repo: 'acme/web',
  overrides: {},
  extraInstructions: null,
  model: null,
  ...fields,
})

describe('resolveRepoConfig', () => {
  it('uses the stack defaults for a Next.js repo', () => {
    expect(resolveRepoConfig(entry(), next)).toEqual({
      repo: 'acme/web',
      install: 'npm ci --no-audit --no-fund',
      hookCheck: 'test "$(git config core.hooksPath)" = .husky/_',
      test: 'npm test',
      build: 'npm run build',
      devServer: 'npm run dev -- --port {{PORT}}',
      appUrl: 'http://localhost:{{PORT}}',
      standardsFile: 'CODING_STANDARDS.md',
      extraInstructions: '',
      model: DEFAULT_MODEL,
    })
  })

  it('starts a Vite dev server on a strict port', () => {
    expect(resolveRepoConfig(entry(), vite).devServer).toBe(
      'npm run dev -- --port {{PORT}} --strictPort',
    )
  })

  it('prefers the Next form when a repo has both', () => {
    const both = {
      dependencies: { next: '16' },
      devDependencies: { vite: '8' },
    }
    expect(resolveRepoConfig(entry(), both).devServer).toBe(
      'npm run dev -- --port {{PORT}}',
    )
  })

  it('falls back to the Next form without a package.json', () => {
    expect(resolveRepoConfig(entry(), null).devServer).toBe(
      'npm run dev -- --port {{PORT}}',
    )
  })

  it('lets each override replace its own default and no other', () => {
    const config = resolveRepoConfig(
      entry({
        overrides: { test: 'npm run test:unit', devServer: 'make dev' },
      }),
      vite,
    )
    expect(config.test).toBe('npm run test:unit')
    expect(config.devServer).toBe('make dev')
    expect(config.build).toBe('npm run build')
    expect(config.install).toBe('npm ci --no-audit --no-fund')
  })

  it('ignores blank overrides', () => {
    const config = resolveRepoConfig(
      entry({ overrides: { build: '  ' } }),
      next,
    )
    expect(config.build).toBe('npm run build')
  })

  it('passes the extra instructions and model through', () => {
    const config = resolveRepoConfig(
      entry({ extraInstructions: 'Use pnpm.', model: 'claude-sonnet-5-5' }),
      next,
    )
    expect(config.extraInstructions).toBe('Use pnpm.')
    expect(config.model).toBe('claude-sonnet-5-5')
  })
})

describe('renderPort', () => {
  it('puts the job port into a command or URL', () => {
    expect(renderPort('npm run dev -- --port {{PORT}}', 5199)).toBe(
      'npm run dev -- --port 5199',
    )
    expect(renderPort('http://localhost:{{ PORT }}', 5199)).toBe(
      'http://localhost:5199',
    )
  })
})

describe('promptArgs', () => {
  const guide = '/factory/docs/agent-browser.md'

  it('hands the prompt the commands, with the job port in the dev server', () => {
    expect(
      promptArgs(resolveRepoConfig(entry(), vite), {
        port: 5199,
        agentBrowserGuide: guide,
      }),
    ).toEqual({
      INSTALL_COMMAND: 'npm ci --no-audit --no-fund',
      TEST_COMMAND: 'npm test',
      BUILD_COMMAND: 'npm run build',
      DEV_SERVER_COMMAND: 'npm run dev -- --port 5199 --strictPort',
      STANDARDS_FILE: 'CODING_STANDARDS.md',
      AGENT_BROWSER_GUIDE: guide,
      EXTRA_INSTRUCTIONS: '',
    })
  })

  it('puts the repo’s extra instructions under their own heading', () => {
    const args = promptArgs(
      resolveRepoConfig(entry({ extraInstructions: 'Use pnpm.' }), next),
      { port: 1, agentBrowserGuide: guide },
    )
    expect(args.EXTRA_INSTRUCTIONS).toBe(
      '## Instructions for this repo\n\nUse pnpm.\n',
    )
  })
})
