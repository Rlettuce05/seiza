CREATE TABLE daily_quota (
  utc_date TEXT PRIMARY KEY,
  reserved_count INTEGER NOT NULL DEFAULT 0 CHECK(reserved_count BETWEEN 0 AND 40),
  reserved_neurons INTEGER NOT NULL DEFAULT 0 CHECK(reserved_neurons BETWEEN 0 AND 8000),
  share_count INTEGER NOT NULL DEFAULT 0 CHECK(share_count BETWEEN 0 AND 50),
  report_count INTEGER NOT NULL DEFAULT 0 CHECK(report_count BETWEEN 0 AND 100)
);

CREATE TABLE rate_limits (
  bucket_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL CHECK(count >= 0),
  max_count INTEGER NOT NULL CHECK(max_count > 0 AND count <= max_count),
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_rate_limits_expires ON rate_limits(expires_at);

CREATE TABLE jobs (
  job_id TEXT PRIMARY KEY,
  job_token_hash TEXT NOT NULL,
  idempotency_key TEXT UNIQUE NOT NULL,
  request_hash TEXT NOT NULL,
  utc_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('QUEUED','INTERPRETING','COMPLETED','ERROR','CANCELLED','EXPIRED')),
  error_code TEXT,
  input_payload TEXT NOT NULL,
  result_payload TEXT,
  partial_payload TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  CHECK(expires_at = created_at + 300)
);
CREATE INDEX idx_jobs_status_expires ON jobs(status, expires_at);
CREATE INDEX idx_jobs_created ON jobs(created_at);

CREATE TABLE shares (
  share_id TEXT PRIMARY KEY,
  idempotency_key TEXT UNIQUE NOT NULL,
  delete_token_hash TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  last_accessed_date TEXT NOT NULL
);
CREATE INDEX idx_shares_last_accessed ON shares(last_accessed_date);

CREATE TABLE share_previews (
  share_id TEXT PRIMARY KEY REFERENCES shares(share_id) ON DELETE CASCADE,
  image_blob BLOB NOT NULL CHECK(length(image_blob) <= 262144)
);

CREATE TABLE revoked_shares (
  share_id TEXT PRIMARY KEY,
  idempotency_key TEXT UNIQUE NOT NULL,
  delete_token_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_revoked_expires ON revoked_shares(expires_at);

CREATE TABLE reports (
  report_id TEXT PRIMARY KEY,
  share_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(reason IN ('SPAM','INAPPROPRIATE','COPYRIGHT','OTHER')),
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_reports_share_id ON reports(share_id);
CREATE INDEX idx_reports_created ON reports(created_at);

CREATE TRIGGER jobs_capacity BEFORE INSERT ON jobs BEGIN
  SELECT CASE WHEN (SELECT count(*) FROM jobs
    WHERE status IN ('QUEUED','INTERPRETING') AND expires_at > NEW.created_at) >= 5
    THEN RAISE(ABORT,'BUSY') END;
END;

CREATE TRIGGER shares_capacity BEFORE INSERT ON shares BEGIN
  SELECT CASE WHEN (SELECT count(*) FROM shares) >= 500
    THEN RAISE(ABORT,'SHARE_CAPACITY') END;
  SELECT CASE WHEN EXISTS(SELECT 1 FROM revoked_shares
    WHERE share_id=NEW.share_id OR idempotency_key=NEW.idempotency_key)
    THEN RAISE(ABORT,'REVOKED') END;
END;
