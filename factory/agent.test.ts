import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { agentEnv, FACTORY_SKILLS, linkSkills } from './agent'

const input = {
  ghConfigDir: '/empty',
  runDir: '/runs/1',
  port: 5199,
  jobId: 'job-1',
}

describe('agentEnv', () => {
  it('starts the agent with no GitHub token and a logged-out gh', () => {
    const env = agentEnv(
      {
        PATH: '/bin',
        GH_TOKEN: 'a',
        GITHUB_TOKEN: 'b',
        GH_ENTERPRISE_TOKEN: 'c',
        GITHUB_ENTERPRISE_TOKEN: 'd',
        GH_REPO: 'o/r',
      },
      input,
    )
    expect(env.GH_TOKEN).toBeUndefined()
    expect(env.GITHUB_TOKEN).toBeUndefined()
    expect(env.GH_ENTERPRISE_TOKEN).toBeUndefined()
    expect(env.GITHUB_ENTERPRISE_TOKEN).toBeUndefined()
    expect(env.GH_REPO).toBeUndefined()
    expect(env.GH_CONFIG_DIR).toBe('/empty')
    expect(env.PATH).toBe('/bin')
  })

  it('gives git no way to authenticate, so it cannot push', () => {
    const env = agentEnv({}, input)
    expect(env.GIT_CONFIG_KEY_0).toBe('credential.helper')
    expect(env.GIT_CONFIG_VALUE_0).toBe('')
    expect(env.GIT_TERMINAL_PROMPT).toBe('0')
    expect(env.GIT_ASKPASS).toBe('/usr/bin/false')
    expect(env.GIT_SSH_COMMAND).toBe('/usr/bin/false')
  })

  it('commits as the factory bot', () => {
    expect(agentEnv({}, input)).toMatchObject({
      GIT_AUTHOR_NAME: 'agent-factory[bot]',
      GIT_COMMITTER_NAME: 'agent-factory[bot]',
    })
  })

  it('hands the agent its run dir, its own port and its own browser session', () => {
    const env = agentEnv({}, { ...input, extra: { PR_NUMBER: '4' } })
    expect(env).toMatchObject({
      OUTPUT_DIR: '/runs/1',
      RUN_DIR: '/runs/1',
      PORT: '5199',
      APP_URL: 'http://localhost:5199',
      AGENT_BROWSER_SESSION: 'job-1',
      PR_NUMBER: '4',
    })
  })
})

describe('linkSkills', () => {
  let dir: string
  let skillsRoot: string
  let worktree: string
  let excludeFile: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-skills-'))
    skillsRoot = path.join(dir, 'factory', '.agents', 'skills')
    for (const skill of FACTORY_SKILLS) {
      fs.mkdirSync(path.join(skillsRoot, skill), { recursive: true })
      fs.writeFileSync(path.join(skillsRoot, skill, 'SKILL.md'), skill)
    }
    worktree = path.join(dir, 'work', 'job-1')
    fs.mkdirSync(worktree, { recursive: true })
    excludeFile = path.join(dir, 'clone', '.git', 'info', 'exclude')
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('links the factory’s skills into the worktree', () => {
    linkSkills({ skillsRoot, worktree, excludeFile })
    for (const skill of FACTORY_SKILLS) {
      const link = path.join(worktree, '.claude', 'skills', skill)
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
      expect(fs.readFileSync(path.join(link, 'SKILL.md'), 'utf8')).toBe(skill)
    }
  })

  it('keeps the links out of git through the clone’s exclude file', () => {
    fs.mkdirSync(path.dirname(excludeFile), { recursive: true })
    fs.writeFileSync(excludeFile, '# git ls-files --others --exclude-from\n')
    linkSkills({ skillsRoot, worktree, excludeFile })
    expect(fs.readFileSync(excludeFile, 'utf8')).toBe(
      '# git ls-files --others --exclude-from\n/.claude/skills/pr\n/.claude/skills/code-review\n',
    )
  })

  it('adds each exclude entry once, however many jobs link', () => {
    linkSkills({ skillsRoot, worktree, excludeFile })
    const second = path.join(dir, 'work', 'job-2')
    fs.mkdirSync(second, { recursive: true })
    linkSkills({ skillsRoot, worktree: second, excludeFile })
    expect(fs.readFileSync(excludeFile, 'utf8')).toBe(
      '/.claude/skills/pr\n/.claude/skills/code-review\n',
    )
  })

  it('leaves a skill the repo already has alone', () => {
    const own = path.join(worktree, '.claude', 'skills', 'pr')
    fs.mkdirSync(own, { recursive: true })
    fs.writeFileSync(path.join(own, 'SKILL.md'), 'the repo’s own')
    const linked = linkSkills({ skillsRoot, worktree, excludeFile })
    expect(linked).toEqual(['code-review'])
    expect(fs.readFileSync(path.join(own, 'SKILL.md'), 'utf8')).toBe(
      'the repo’s own',
    )
    expect(fs.readFileSync(excludeFile, 'utf8')).toBe(
      '/.claude/skills/code-review\n',
    )
  })
})
