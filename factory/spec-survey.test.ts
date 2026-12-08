import { describe, expect, it } from 'vitest'

import { parseQueueLines, surveyQueue, type QueueIssue } from './spec-survey'

const ticket = (
  number: number,
  position: number,
  options: { depends?: number[]; state?: string; labels?: string[] } = {},
): QueueIssue => ({
  number,
  state: options.state ?? 'OPEN',
  labels: options.labels ?? ['spec:1', 'agent:queued'],
  body: `Part of #1\n\nPosition: ${position}\nDepends on: ${(options.depends ?? []).join(', ')}\nShape: ui-only\n\n---\n\nBody`,
})

describe('parseQueueLines', () => {
  it('reads the position and the dependencies', () => {
    expect(parseQueueLines('Position: 3\nDepends on: 1, 2\nShape: x')).toEqual({
      position: 3,
      depends: [1, 2],
    })
  })

  it('puts a ticket with no position last and reads an empty Depends on as none', () => {
    expect(parseQueueLines('Depends on: \nShape: x')).toEqual({
      position: 999,
      depends: [],
    })
  })
})

describe('surveyQueue', () => {
  it('decomposes a spec that has no queue yet', () => {
    expect(surveyQueue([])).toEqual({ mode: 'decompose' })
  })

  it('takes the lowest open position whose dependencies are closed', () => {
    const queue = [
      ticket(12, 2, { depends: [1] }),
      ticket(11, 1, { state: 'CLOSED' }),
      ticket(13, 3, { depends: [2] }),
    ]
    expect(surveyQueue(queue)).toEqual({
      mode: 'implement',
      ticket: 12,
      remaining: 2,
      parked: 0,
    })
  })

  it('skips a ticket whose dependency is still open', () => {
    const queue = [
      ticket(12, 2, { depends: [1] }),
      ticket(11, 1),
      ticket(14, 3),
    ]
    expect(surveyQueue(queue)).toMatchObject({ mode: 'implement', ticket: 11 })
    expect(surveyQueue([queue[0], queue[2]])).toMatchObject({
      mode: 'implement',
      ticket: 14,
    })
  })

  it('skips a parked ticket, so a failure is not rebuilt every tick', () => {
    const queue = [
      ticket(11, 1, { labels: ['spec:1', 'agent:blocked'] }),
      ticket(12, 2),
    ]
    expect(surveyQueue(queue)).toEqual({
      mode: 'implement',
      ticket: 12,
      remaining: 1,
      parked: 1,
    })
  })

  it('is drained when every ticket is closed', () => {
    expect(surveyQueue([ticket(11, 1, { state: 'CLOSED' })])).toEqual({
      mode: 'drained',
      remaining: 0,
      parked: 0,
    })
  })

  it('is drained when the only open tickets wait on a parked one', () => {
    const queue = [
      ticket(11, 1, { labels: ['agent:blocked'] }),
      ticket(12, 2, { depends: [1] }),
    ]
    expect(surveyQueue(queue)).toEqual({
      mode: 'drained',
      remaining: 1,
      parked: 1,
    })
  })
})
