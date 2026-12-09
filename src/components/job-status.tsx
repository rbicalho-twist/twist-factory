import { Badge } from '@/components/ui/badge'
import { paths } from '@/utils/paths'
import type { JobRecord, JobStatus } from '../../factory/store/types'

const VARIANT: {
  readonly [S in JobStatus]: 'default' | 'secondary' | 'destructive' | 'outline'
} = {
  queued: 'outline',
  running: 'default',
  succeeded: 'secondary',
  failed: 'destructive',
  blocked: 'destructive',
  'nothing-to-do': 'outline',
}

/** The job's kind and, unless `hideStatus`, its status, linking to its log. */
const JobStatusLink = ({
  job,
  hideStatus = false,
}: {
  job: JobRecord
  hideStatus?: boolean
}) => (
  <a
    href={paths.jobLog(job.id)}
    target="_blank"
    rel="noreferrer"
    title={job.outcome ?? `Job ${job.id}`}
    onClick={(event) => event.stopPropagation()}
    className="inline-flex items-center gap-1 hover:underline"
  >
    <span>{job.kind}</span>
    {!hideStatus && <Badge variant={VARIANT[job.status]}>{job.status}</Badge>}
  </a>
)

export { JobStatusLink }
