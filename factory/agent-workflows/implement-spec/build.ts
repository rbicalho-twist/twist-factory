import * as path from 'node:path'

import * as sandcastle from '@ai-hero/sandcastle'
import { noSandbox } from '@ai-hero/sandcastle/sandboxes/no-sandbox'

import { claudeAgent, factoryPromptArgs } from '../shared/common'

// Like the one-off implementer: the agent edits and commits, through the
// pre-commit hook; the factory pushes and opens the PR.
await sandcastle.run({
  name: 'build-ticket',
  agent: claudeAgent(),
  sandbox: noSandbox(),
  logging: { type: 'stdout' },
  promptFile: path.join(import.meta.dirname, 'build-prompt.md'),
  promptArgs: factoryPromptArgs(),
})
