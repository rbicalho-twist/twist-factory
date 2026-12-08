// The end of a failed job's log, folded into its failure comment, so you can
// tell from GitHub (on your phone, say) what went wrong. The full log stays
// on the machine that ran the job.

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/gu

/** GitHub rejects a comment over 65536 characters. */
const MAX_CHARS = 20_000

export const tailLines = (log: string, lines: number): string => {
  const kept = log
    .replace(ANSI, '')
    .replace(/\r(?!\n)/gu, '\n')
    .trimEnd()
    .split('\n')
    .slice(-lines)
    .join('\n')
  return kept.length > MAX_CHARS ? kept.slice(-MAX_CHARS) : kept
}

/** A fence longer than any run of backticks in the text, so it cannot close early. */
export const fenceFor = (text: string): string => {
  const longest = Math.max(
    0,
    ...(text.match(/`+/gu) ?? []).map((run) => run.length),
  )
  return '`'.repeat(Math.max(3, longest + 1))
}

export const failureDetails = (log: string, lines = 80): string => {
  const tail = tailLines(log, lines)
  if (tail.trim() === '') return ''
  const fence = fenceFor(tail)
  return [
    '',
    '',
    `<details><summary>The last ${lines} lines of the log</summary>`,
    '',
    `${fence}text`,
    tail,
    fence,
    '',
    '</details>',
  ].join('\n')
}
