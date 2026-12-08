import { z } from 'zod'

// The plan the explore run hands back. The factory checks the whole plan
// (factory/explore-plan.ts), then does what it says, and it branches on `tag`.
export const explorePlanSchema = z
  .strictObject({
    issues: z
      .array(
        z.strictObject({
          id: z
            .number()
            .int()
            .describe('The id of the issue this entry is for: 42 for LOC-42.'),
          tag: z
            .enum(['easy-call', 'needs-a-human', 'blocked'])
            .describe(
              'The call. A duplicate takes the tag of the issue it duplicates.',
            ),
          duplicate_of: z
            .number()
            .int()
            .optional()
            .describe(
              'Only on a duplicate: the id of the issue it duplicates, the oldest surviving one in the batch or any issue in open-issues.json. That issue survives. Leave it out when this issue survives.',
            ),
          findings: z
            .string()
            .min(1)
            .describe(
              'The Markdown findings to record on the issue, as-is. The implementer reads them.',
            ),
        }),
      )
      .describe('One entry per issue in the batch. Every issue exactly once.'),
  })
  .describe('The explore plan.')
