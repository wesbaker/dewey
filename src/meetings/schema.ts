import type { DatabaseSync } from "node:sqlite";

export function createMeetingSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meetings (
      month TEXT PRIMARY KEY,
      state TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS meeting_rsvps (
      month TEXT NOT NULL REFERENCES meetings(month),
      attendance_revision INTEGER NOT NULL,
      member_id TEXT NOT NULL,
      response TEXT NOT NULL CHECK (response IN ('yes', 'no')),
      PRIMARY KEY (month, attendance_revision, member_id)
    );
    CREATE TABLE IF NOT EXISTS meeting_jobs (
      job_key TEXT PRIMARY KEY,
      month TEXT NOT NULL REFERENCES meetings(month),
      task TEXT NOT NULL,
      due_at TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      claim_token TEXT,
      lease_until TEXT,
      finished INTEGER NOT NULL DEFAULT 0,
      last_error TEXT
    );
    CREATE TABLE IF NOT EXISTS meeting_sends (
      nonce TEXT PRIMARY KEY,
      started_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS restaurant_lookup_usage (
      day TEXT PRIMARY KEY,
      requests INTEGER NOT NULL
    );
  `);
}
