/** Every board query starts with this, so one invalidation refreshes them all. */
export const BOARD_QUERY_KEY = ['board'] as const

/** Every repo query starts with this, so one invalidation refreshes them all. */
export const REPOS_QUERY_KEY = ['repos'] as const

export const issueQueryKey = (id: number) => ['issue', id] as const

/** How often the board and the side sheet refresh themselves. */
export const POLL_MS = 5000
