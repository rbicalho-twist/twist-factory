import { GitPullRequestIcon } from '@phosphor-icons/react'

import { paths } from '@/utils/paths'

/** The issue's PR on GitHub. */
const PrLink = ({ repo, prNumber }: { repo: string; prNumber: number }) => (
  <a
    href={paths.pullRequest(repo, prNumber)}
    target="_blank"
    rel="noreferrer"
    onClick={(event) => event.stopPropagation()}
    className="inline-flex items-center gap-1 hover:underline"
  >
    <GitPullRequestIcon />#{prNumber}
  </a>
)

export { PrLink }
