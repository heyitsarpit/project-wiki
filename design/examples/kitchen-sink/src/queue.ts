import { nextDelay } from "./backoff_policy.js";

export interface Job {
  readonly id: string;
  readonly attempts: number;
  readonly dueAt: number;
}

export const MAX_ATTEMPTS = 5;

export function enqueue(jobs: readonly Job[], id: string, now: number): readonly Job[] {
  return [...jobs, { id, attempts: 0, dueAt: now }];
}

export function nextDue(jobs: readonly Job[], now: number): Job | undefined {
  const due = jobs.filter((job) => job.dueAt <= now);
  return due.sort((a, b) => a.dueAt - b.dueAt || a.id.localeCompare(b.id))[0];
}

export function retry(job: Job, now: number): Job | undefined {
  if (job.attempts + 1 >= MAX_ATTEMPTS) return undefined;
  return { ...job, attempts: job.attempts + 1, dueAt: now + nextDelay(job.attempts + 1) };
}
