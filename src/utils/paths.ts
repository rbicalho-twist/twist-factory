export const paths = {
  home: () => '/',
  /** The job's log, served from its run dir. */
  jobLog: (jobId: string) => `/api/jobs/${encodeURIComponent(jobId)}/log`,
  pullRequest: (repo: string, prNumber: number) =>
    `https://github.com/${repo}/pull/${prNumber}`,
}
