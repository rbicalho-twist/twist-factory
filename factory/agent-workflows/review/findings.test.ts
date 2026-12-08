import { describe, expect, it } from 'vitest'

import { diffLines, placeFindings, reviewRequest } from './findings'
import type { ReviewComment } from './review-schema'

const diff = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -10,4 +10,5 @@ export const a = () => {',
  ' const one = 1',
  '-const two = 2',
  '+const two = 3',
  '+const three = 3',
  ' const four = 4',
  ' return one',
  '@@ -40,2 +41,2 @@',
  '-old',
  '+new',
  ' kept',
  'diff --git a/src/new.ts b/src/new.ts',
  'new file mode 100644',
  'index 0000000..3333333',
  '--- /dev/null',
  '+++ b/src/new.ts',
  '@@ -0,0 +1,2 @@',
  '+first',
  '+second',
  'diff --git a/src/gone.ts b/src/gone.ts',
  'deleted file mode 100644',
  '--- a/src/gone.ts',
  '+++ /dev/null',
  '@@ -1,1 +0,0 @@',
  '-bye',
  '',
].join('\n')

describe('diffLines', () => {
  it('lists the new-side lines of every hunk, per file', () => {
    const lines = diffLines(diff)
    expect([...lines.get('src/a.ts')!]).toEqual([10, 11, 12, 13, 14, 41, 42])
    expect([...lines.get('src/new.ts')!]).toEqual([1, 2])
  })

  it('leaves out deleted files, which have no new side', () => {
    expect(diffLines(diff).has('src/gone.ts')).toBe(false)
  })

  it('does not count a removed line as a line of the new file', () => {
    expect(diffLines(diff).get('src/a.ts')!.has(15)).toBe(false)
  })

  it('reads an empty diff as no lines at all', () => {
    expect(diffLines('').size).toBe(0)
  })

  it('handles a hunk header with no line counts', () => {
    const one = [
      'diff --git a/x b/x',
      '--- a/x',
      '+++ b/x',
      '@@ -3 +3 @@',
      '-a',
      '+b',
    ].join('\n')
    expect([...diffLines(one).get('x')!]).toEqual([3])
  })
})

const finding = (overrides: Partial<ReviewComment>): ReviewComment => ({
  axis: 'standards',
  title: 'Magic number',
  path: 'src/a.ts',
  line: 12,
  body: 'Name it.',
  ...overrides,
})

describe('placeFindings', () => {
  it('posts a finding on a line in the diff inline', () => {
    const placed = placeFindings(diff, [finding({})])
    expect(placed.posted).toEqual([finding({})])
    expect(placed.dropped).toEqual([])
  })

  it('drops a finding outside every hunk, for the verdict to carry', () => {
    const outside = finding({ line: 30 })
    const otherFile = finding({ path: 'src/untouched.ts', line: 1 })
    const deleted = finding({ path: 'src/gone.ts', line: 1 })
    const placed = placeFindings(diff, [outside, otherFile, deleted])
    expect(placed.posted).toEqual([])
    expect(placed.dropped).toEqual([outside, otherFile, deleted])
  })

  it('keeps the order the review gave', () => {
    const a = finding({ title: 'A', line: 41 })
    const b = finding({ title: 'B', line: 99 })
    const c = finding({ title: 'C', path: 'src/new.ts', line: 1 })
    const placed = placeFindings(diff, [a, b, c])
    expect(placed.posted.map(({ title }) => title)).toEqual(['A', 'C'])
    expect(placed.dropped.map(({ title }) => title)).toEqual(['B'])
  })
})

describe('reviewRequest', () => {
  it('puts each posted finding on the right-hand side of its line, at the reviewed commit', () => {
    const request = reviewRequest('abc123', [finding({})])
    expect(request).toEqual({
      commit_id: 'abc123',
      event: 'COMMENT',
      body: expect.any(String),
      comments: [
        { path: 'src/a.ts', line: 12, side: 'RIGHT', body: 'Name it.' },
      ],
    })
  })
})
