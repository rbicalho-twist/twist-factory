export const paths = {
  home: () => '/',
  settings: () => '/settings',
  settingsRepos: () => '/settings/repos',
  /** The dashboard's API for one registered repo. */
  repoApi: (repo: string) =>
    `/api/repos/${repo.split('/').map(encodeURIComponent).join('/')}`,
  gitHubRepo: (repo: string) => `https://github.com/${repo}`,
  /** The job's log, served from its run dir. */
  jobLog: (jobId: string) => `/api/jobs/${encodeURIComponent(jobId)}/log`,
  pullRequest: (repo: string, prNumber: number) =>
    `https://github.com/${repo}/pull/${prNumber}`,
}
