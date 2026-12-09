import { randomUUID } from "node:crypto";
import { withDataStore, withDataStoreTransaction } from "../data.js";
import { monthKey, type Month } from "./planning.js";

type Job = { attempts: number; claim_token: string };
const MINUTE = 60_000;

export async function runJob(month: Month, task: string, key: string, now: Date, work: (attempt: number) => Promise<void | number>): Promise<boolean> {
  const stamp = now.toISOString();
  const claim = randomUUID();
  const row = withDataStoreTransaction(db => {
    db.prepare(`
      INSERT OR IGNORE INTO meeting_jobs (job_key, month, task, due_at) VALUES (?, ?, ?, ?)
    `).run(key, monthKey(month), task, stamp);
    return db.prepare(`
      UPDATE meeting_jobs SET claim_token = ?, lease_until = ?, attempts = attempts + 1
      WHERE job_key = ? AND finished = 0 AND due_at <= ? AND (lease_until IS NULL OR lease_until <= ?)
      RETURNING attempts, claim_token
    `).get(claim, new Date(now.getTime() + 5 * MINUTE).toISOString(), key, stamp, stamp) as Job | undefined;
  });
  if (!row) return false;
  try {
    const delay = await work(row.attempts);
    withDataStore(db => db.prepare(`
      UPDATE meeting_jobs SET finished = ?, due_at = ?, attempts = 0, claim_token = NULL, lease_until = NULL, last_error = NULL
      WHERE job_key = ? AND claim_token = ?
    `).run(typeof delay === "number" ? 0 : 1,
      new Date(now.getTime() + (delay ?? 0)).toISOString(), key, claim));
  } catch (error) {
    const delay = ([1, 5, 15, 60][Math.min(row.attempts - 1, 3)]) * MINUTE;
    withDataStore(db => db.prepare(`
      UPDATE meeting_jobs SET due_at = ?, last_error = ?, claim_token = NULL, lease_until = NULL
      WHERE job_key = ? AND claim_token = ?
    `).run(new Date(now.getTime() + delay).toISOString(),
      (error instanceof Error ? error.message : String(error)).slice(0, 350), key, claim));
    console.error("[dewey meeting]", task, monthKey(month), error);
  }
  return true;
}

export function jobFailures(month?: Month): { month: string; task: string; attempts: number; error: string }[] {
  return withDataStore(db => db.prepare(`
    SELECT month, task, attempts, last_error AS error FROM meeting_jobs
    WHERE finished = 0 AND last_error IS NOT NULL AND (? IS NULL OR month = ?)
    ORDER BY month, task
  `).all(month ? monthKey(month) : null, month ? monthKey(month) : null)) as
    { month: string; task: string; attempts: number; error: string }[];
}
