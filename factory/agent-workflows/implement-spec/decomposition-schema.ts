import { z } from 'zod'

// The decompose run's answer: one spec turned into an ordered queue of
// tickets. The factory files one child issue per entry under the spec in its
// store, and then builds them one frontier ticket at a time.
export const specDecompositionSchema = z
  .strictObject({
    tickets: z
      .array(
        z.strictObject({
          position: z
            .number()
            .int()
            .min(1)
            .describe(
              'Build order, starting at 1. The factory always takes the lowest queued position whose dependencies are in review or done.',
            ),
          title: z
            .string()
            .max(100)
            .describe(
              'The issue title. Say what the ticket delivers, not which layer it edits.',
            ),
          body: z
            .string()
            .describe(
              'The ticket. Markdown, with a `## What` and a `## Done when`. The second is what the reviewer checks the pull request against, so it has to be checkable from a diff.',
            ),
          shape: z
            .enum(['module', 'route-only', 'ui-only', 'cross-cutting'])
            .describe(
              "Where the ticket's change mostly lands. `module`: a rule, calculation or data access behind a deep module's entry point under app/modules/, with its tests. `route-only`: a route, page or handler that wires finished modules in, and nothing it calls changes. `ui-only`: components and what they render, no behaviour change. `cross-cutting`: more than one of these at once, usually a ticket worth splitting.",
            ),
          depends_on: z
            .array(z.number().int().min(1))
            .describe(
              'Earlier positions that must be in review or done first. Empty means it can be built the moment the queue opens.',
            ),
        }),
      )
      .min(1)
      .max(12)
      .describe(
        'The queue, in build order. Keep it short. A queue longer than about eight is a spec that wanted decomposing into two specs.',
      ),
  })
  .describe('The spec, cut into an ordered queue of tickets.')
