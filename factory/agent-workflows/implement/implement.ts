import * as path from 'node:path'

import * as sandcastle from '@ai-hero/sandcastle'
import { noSandbox } from '@ai-hero/sandcastle/sandboxes/no-sandbox'

import { claudeAgent, factoryPromptArgs } from '../shared/common'

// The agent edits files and commits them itself, so the repo's pre-commit
// hook runs on its work and it has to fix whatever the hook rejects. It does
// not push or open the PR, and it holds no GitHub token to do either: the
// factory does both after it, in factory/jobs/.
await sandcastle.run({
  name: 'implement',
  agent: claudeAgent(),
  sandbox: noSandbox(),
  logging: { type: 'stdout' },
  promptFile: path.join(import.meta.dirname, 'prompt.md'),
  promptArgs: factoryPromptArgs(),
})
