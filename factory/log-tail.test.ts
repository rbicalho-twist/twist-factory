import { describe, expect, it } from 'vitest'

import { failureDetails, fenceFor, tailLines } from './log-tail'

describe('tailLines', () => {
  it('keeps the last lines and strips colour codes', () => {
    const log = ['one', '\u001b[31mtwo\u001b[0m', 'three', ''].join('\n')
    expect(tailLines(log, 2)).toBe('two\nthree')
  })

  it("turns a progress bar's carriage returns into lines", () => {
    expect(tailLines('10%\r50%\r100%\ndone', 2)).toBe('100%\ndone')
  })
})

describe('fenceFor', () => {
  it('is three backticks, or one more than the longest run in the text', () => {
    expect(fenceFor('plain')).toBe('```')
    expect(fenceFor('has ```` four')).toBe('`````')
  })
})

describe('failureDetails', () => {
  it('is empty for an empty log', () => {
    expect(failureDetails('  \n')).toBe('')
  })

  it('folds the tail into a details block', () => {
    expect(failureDetails('a\nb\nc', 2)).toBe(
      '\n\n<details><summary>The last 2 lines of the log</summary>\n\n```text\nb\nc\n```\n\n</details>',
    )
  })
})
