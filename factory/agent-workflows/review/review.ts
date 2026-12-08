import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'

import * as sandcastle from '@ai-hero/sandcastle'
import { noSandbox } from '@ai-hero/sandcastle/sandboxes/no-sandbox'

import { claudeAgent, factoryPromptArgs, required } from '../shared/common'
import { extractionPrompt } from '../shared/extraction-prompt'
import { runWithExtraction } from '../shared/run-with-extraction'
import { placeFindings, reviewRequest } from './findings'
import { addLeftFindings } from './left-findings'
import { reviewSchema } from './review-schema'

// The agent fixes and commits, writes the verdict file, and hands back the
// findings it left. This script places those findings: inline where the diff
// allows, in the verdict otherwise. The factory pushes the commits, posts the
// verdict and the inline comments, and marks the PR ready.

const RUN_DIR = required('RUN_DIR')
const BASE_REF = required('BASE_REF')
const VERDICT = path.join(RUN_DIR, 'review-verdict.md')

const result = await runWithExtraction({
  name: 'review',
  agent: claudeAgent(),
  sandbox: noSandbox(),
  logging: { type: 'stdout' },
  promptFile: path.join(import.meta.dirname, 'prompt.md'),
  promptArgs: {
    ...factoryPromptArgs(),
    PR_NUMBER: required('PR_NUMBER'),
    BRANCH: required('BRANCH'),
    BASE_REF,
  },
  output: sandcastle.Output.object({ tag: 'comments', schema: reviewSchema }),
  extractionPrompt: extractionPrompt('comments', reviewSchema),
})

const git = (...args: string[]): string =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

// The diff after the agent's commits: the comments land on that. The
// prefixes and quoting are pinned, whatever the repo's git config says,
// because `placeFindings` reads the `+++ b/<path>` lines.
const { posted, dropped } = placeFindings(
  git(
    '-c',
    'core.quotePath=false',
    'diff',
    '--no-ext-diff',
    '--no-color',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    `origin/${BASE_REF}...HEAD`,
  ),
  result.output.comments,
)
for (const { path: file, line } of dropped) {
  console.error(
    `${file}:${line} is not in the diff: the finding goes in the verdict.`,
  )
}

// With no verdict, the findings still need a home. No `## Standards:`
// heading, so the factory leaves the PR a draft.
const verdict = fs.existsSync(VERDICT)
  ? fs.readFileSync(VERDICT, 'utf8')
  : 'The review run produced no verdict. See the logs. Re-add `agent:review` to retry.\n'
fs.writeFileSync(VERDICT, addLeftFindings(verdict, posted, dropped))

fs.writeFileSync(
  path.join(RUN_DIR, 'review-comments.json'),
  JSON.stringify(
    reviewRequest(git('rev-parse', 'HEAD').trim(), posted),
    null,
    2,
  ),
)
