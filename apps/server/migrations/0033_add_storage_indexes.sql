-- Migration number: 0033    2026-12-11
-- Indexes for the janitor and metrics hot paths: the log-retention sweep
-- filters by created_at alone, and usage pruning/series reads scan bucket_ts.
CREATE INDEX IF NOT EXISTS idx_device_logs_created_at ON device_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_device_usage_bucket_ts ON device_usage(bucket_ts);
