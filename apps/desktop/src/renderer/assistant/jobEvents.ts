import { TERMINAL_JOB_STATUSES, type JobView } from '@chaeyn/classify-jobs'

export function isRoutineWorker(job: JobView): boolean {
  return job.kind === 'cron'
}

export function liveJobCards(jobs: readonly JobView[]): JobView[] {
  return jobs.filter((job) => !TERMINAL_JOB_STATUSES.has(job.status) && !isRoutineWorker(job))
}
