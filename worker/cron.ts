import type { WorkerEnv } from "./env";

function utcDateDaysAgo(nowSec: number, days: number): string {
  const d = new Date((nowSec - days * 86400) * 1000);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Daily cleanup cron (01:00 UTC, spec 12.2 & 15.3).
 * Deletes expired records in indexed batches of at most 500 rows per table.
 */
export async function handleDailyCleanup(
  env: WorkerEnv,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<void> {
  const jobsCutoff = nowSec - 86400; // 24 hours retention
  const dailyQuotaCutoffDate = utcDateDaysAgo(nowSec, 2); // >2 days old
  const reportsCutoff = nowSec - 30 * 86400; // 30 days
  const shareCutoffDate = utcDateDaysAgo(nowSec, 180); // 180 calendar days
  const revokedExpiresAt = nowSec + 180 * 86400;

  // 1. Expired/old jobs (>24h)
  await env.DB.prepare(
    `DELETE FROM jobs WHERE job_id IN (
       SELECT job_id FROM jobs WHERE created_at < ? ORDER BY created_at ASC LIMIT 500
     )`
  )
    .bind(jobsCutoff)
    .run();

  // 2. Expired rate_limits
  await env.DB.prepare(
    `DELETE FROM rate_limits WHERE bucket_key IN (
       SELECT bucket_key FROM rate_limits WHERE expires_at <= ? ORDER BY expires_at ASC LIMIT 500
     )`
  )
    .bind(nowSec)
    .run();

  // 3. Old daily_quota (>2 days)
  await env.DB.prepare(
    `DELETE FROM daily_quota WHERE utc_date IN (
       SELECT utc_date FROM daily_quota WHERE utc_date < ? ORDER BY utc_date ASC LIMIT 500
     )`
  )
    .bind(dailyQuotaCutoffDate)
    .run();

  // 4. Expired revoked_shares
  await env.DB.prepare(
    `DELETE FROM revoked_shares WHERE share_id IN (
       SELECT share_id FROM revoked_shares WHERE expires_at <= ? ORDER BY expires_at ASC LIMIT 500
     )`
  )
    .bind(nowSec)
    .run();

  // 5. Old reports (>30 days)
  await env.DB.prepare(
    `DELETE FROM reports WHERE report_id IN (
       SELECT report_id FROM reports WHERE created_at < ? ORDER BY created_at ASC LIMIT 500
     )`
  )
    .bind(reportsCutoff)
    .run();

  // 6. Expired shares (last_accessed_date <= today - 180 days): record revocation first, then delete share (CASCADE deletes preview)
  const expiredShares = await env.DB.prepare(
    `SELECT share_id, idempotency_key, delete_token_hash
     FROM shares
     WHERE last_accessed_date <= ?
     ORDER BY last_accessed_date ASC
     LIMIT 500`
  )
    .bind(shareCutoffDate)
    .all<{ share_id: string; idempotency_key: string; delete_token_hash: string }>();

  for (const row of expiredShares.results ?? []) {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO revoked_shares (share_id, idempotency_key, delete_token_hash, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(share_id) DO NOTHING`
      ).bind(row.share_id, row.idempotency_key, row.delete_token_hash, revokedExpiresAt),
      env.DB.prepare("DELETE FROM shares WHERE share_id = ?").bind(row.share_id),
    ]);
  }
}
