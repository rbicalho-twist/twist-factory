import { describe, expect, it } from 'vitest'

import type { ActivityKind, ActivityRecord } from './store/types'
import { renderLocalTicket, ticketFooter } from './ticket'

const activity = (
  id: number,
  kind: ActivityKind,
  body: string,
): ActivityRecord => ({
  id,
  issueId: 7,
  jobId: `job-${id}`,
  kind,
  body,
  at: `2026-12-0${id}T10:00:00.000Z`,
})

describe('renderLocalTicket', () => {
  const issue = { id: 7, title: 'Fix it', description: 'It is broken' }

  it('is the title and description when there are no findings', () => {
    expect(renderLocalTicket(issue, [])).toBe('# Fix it\n\nIt is broken')
  })

  it("adds explore's findings, oldest first, and leaves out status and error entries", () => {
    const rendered = renderLocalTicket(issue, [
      activity(1, 'finding', 'The header is sticky.'),
      activity(2, 'status', 'Building on `mac`.'),
      activity(3, 'error', 'Implementer run failed.'),
      activity(4, 'finding', 'See also the footer.'),
    ])
    expect(rendered).toBe(
      [
        '# Fix it',
        '',
        'It is broken',
        '',
        '## Findings',
        '',
        '### 2026-12-01T10:00:00.000Z',
        '',
        'The header is sticky.',
        '',
        '### 2026-12-04T10:00:00.000Z',
        '',
        'See also the footer.',
        '',
      ].join('\n'),
    )
  })
})

describe('ticketFooter', () => {
  it('names the ticket and carries its title and description in a collapsed block', () => {
    expect(
      ticketFooter({ id: 7, title: 'Fix it', description: 'It is broken' }),
    ).toEqual([
      'Factory ticket LOC-7.',
      '',
      '<details><summary>LOC-7: Fix it</summary>',
      '',
      'It is broken',
      '',
      '</details>',
    ])
  })

  it('names the spec as well, for a spec child', () => {
    const footer = ticketFooter(
      { id: 12, title: 'Add the model', description: 'Body' },
      { spec: 10 },
    )
    expect(footer[0]).toBe('Factory ticket LOC-12, part of spec LOC-10.')
    expect(footer).toContain(
      '<details><summary>LOC-12: Add the model</summary>',
    )
  })

  it('closes no issue', () => {
    const footer = ticketFooter({ id: 7, title: 'T', description: 'B' })
    expect(footer.join('\n')).not.toMatch(/\b(?:closes|fixes|resolves) #\d/iu)
  })
})
