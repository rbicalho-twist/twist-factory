import * as path from 'node:path'

import * as sandcastle from '@ai-hero/sandcastle'
import { noSandbox } from '@ai-hero/sandcastle/sandboxes/no-sandbox'

import { claudeAgent, factoryPromptArgs, writeJson } from '../shared/common'
import { extractionPrompt } from '../shared/extraction-prompt'
import { runWithExtraction } from '../shared/run-with-extraction'
import { specDecompositionSchema } from './decomposition-schema'

// This run writes tickets, not code. The factory files them as the spec's
// children in its store after it, from queue.json.
const result = await runWithExtraction({
  name: 'decompose',
  agent: claudeAgent(),
  sandbox: noSandbox(),
  logging: { type: 'stdout' },
  promptFile: path.join(import.meta.dirname, 'decompose-prompt.md'),
  promptArgs: factoryPromptArgs(),
  output: sandcastle.Output.object({
    tag: 'queue',
    schema: specDecompositionSchema,
  }),
  extractionPrompt: extractionPrompt('queue', specDecompositionSchema),
})

writeJson('queue.json', result.output)
