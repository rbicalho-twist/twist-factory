import { LABEL } from './labels'

// The implement-spec queue's program counter. Every ticket the decompose run
// writes is labelled `spec:<n>` and carries `Position:` and `Depends on:`
// lines in its body. The frontier is the lowest open position whose
// dependencies are all closed and which nobody has parked.

export type QueueIssue = {
  readonly number: number
  readonly state: string
  readonly labels: readonly string[]
  readonly body: string
}

export type Survey =
  | { readonly mode: 'decompose' }
  | {
      readonly mode: 'implement'
      readonly ticket: number
      readonly remaining: number
      readonly parked: number
    }
  | {
      readonly mode: 'drained'
      readonly remaining: number
      readonly parked: number
    }

export const parseQueueLines = (
  body: string,
): { position: number; depends: number[] } => {
  const position = body.match(/Position:\s*([0-9]+)/u)?.[1]
  const depends = body.match(/Depends on:[ \t]*([0-9, \t]*)/u)?.[1] ?? ''
  return {
    position: position === undefined ? 999 : Number.parseInt(position, 10),
    depends: depends
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
      .map((part) => Number.parseInt(part, 10)),
  }
}

export const surveyQueue = (queue: readonly QueueIssue[]): Survey => {
  if (queue.length === 0) return { mode: 'decompose' }
  const tickets = queue
    .map((issue) => ({
      ...issue,
      ...parseQueueLines(issue.body),
      open: issue.state.toUpperCase() === 'OPEN',
      parked: issue.labels.includes(LABEL.blocked),
    }))
    .sort((a, b) => a.position - b.position)
  const closed = new Set(
    tickets.filter((ticket) => !ticket.open).map((ticket) => ticket.position),
  )
  const waiting = tickets.filter((ticket) => ticket.open && !ticket.parked)
  const parked = tickets.filter((ticket) => ticket.open && ticket.parked).length
  const frontier = waiting.find((ticket) =>
    ticket.depends.every((position) => closed.has(position)),
  )
  if (!frontier) return { mode: 'drained', remaining: waiting.length, parked }
  return {
    mode: 'implement',
    ticket: frontier.number,
    remaining: waiting.length,
    parked,
  }
}
