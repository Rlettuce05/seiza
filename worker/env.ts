import type { Ai, D1Database, Fetcher, Queue } from "@cloudflare/workers-types";

export interface GenerationQueueMessage {
  job_id: string;
}

export interface WorkerEnv {
  DB: D1Database;
  GENERATION_QUEUE: Queue<GenerationQueueMessage>;
  AI?: Ai;
  ASSETS?: Fetcher;
  HMAC_SECRET?: string;
  TURNSTILE_SECRET_KEY?: string;
  TURNSTILE_EXPECTED_HOSTNAME?: string;
  LOCAL_MOCK_AI?: string;
  LOCAL_MOCK_TURNSTILE?: string;
}

export const MAX_GENERATION_BODY_BYTES = 208 * 1024;
export const MAX_GENERATION_PNG_BYTES = 128 * 1024;
export const MAX_SHARE_BODY_BYTES = 416 * 1024;
export const MAX_SHARE_CONSTELLATION_BYTES = 64 * 1024;
export const MAX_SHARE_OGP_PNG_BYTES = 256 * 1024;
export const MAX_REPORT_BODY_BYTES = 4 * 1024;

export const DAILY_GENERATION_LIMIT = 40;
export const DAILY_NEURONS_RESERVATION = 200;
export const CLIENT_DAILY_GENERATION_LIMIT = 3;
export const IP_DAILY_GENERATION_LIMIT = 10;
export const JOB_TTL_SECONDS = 300;
export const UTC_GENERATION_CUTOFF_MINUTES = 23 * 60 + 55;

export const DAILY_SHARE_LIMIT = 50;
export const CLIENT_DAILY_SHARE_LIMIT = 5;
export const IP_DAILY_SHARE_LIMIT = 20;
export const DAILY_REPORT_LIMIT = 100;
export const CLIENT_DAILY_REPORT_LIMIT = 3;
export const IP_DAILY_REPORT_LIMIT = 10;
export const SHARE_RETENTION_DAYS = 180;
export const REVOKED_RETENTION_SECONDS = 180 * 86400;

export function isShareExpired(lastAccessedDate: string, todayUtcDate: string): boolean {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(lastAccessedDate);
  if (!parts) return true;
  const y = Number(parts[1]);
  const m = Number(parts[2]);
  const d = Number(parts[3]);
  const expiry = new Date(Date.UTC(y, m - 1, d + SHARE_RETENTION_DAYS));
  const ey = expiry.getUTCFullYear();
  const em = String(expiry.getUTCMonth() + 1).padStart(2, "0");
  const ed = String(expiry.getUTCDate()).padStart(2, "0");
  const expiryDate = `${ey}-${em}-${ed}`;
  return todayUtcDate >= expiryDate;
}

export function getUtcDateAndCutoff(nowSec: number): {
  utcDate: string;
  pastCutoff: boolean;
  secondsUntilNextUtcDay: number;
} {
  const d = new Date(nowSec * 1000);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  const utcDate = `${year}-${month}-${day}`;

  const minutesOfDay = d.getUTCHours() * 60 + d.getUTCMinutes();
  const pastCutoff = minutesOfDay >= UTC_GENERATION_CUTOFF_MINUTES;

  const nextMidnightSec = Math.floor(Date.UTC(year, d.getUTCMonth(), d.getUTCDate() + 1) / 1000);
  const secondsUntilNextUtcDay = Math.max(1, nextMidnightSec - nowSec);

  return { utcDate, pastCutoff, secondsUntilNextUtcDay };
}
