-- Flag each project env var as secret. Existing rows stay non-secret and keep
-- their value untouched; D1/SQLite both support ADD COLUMN with a constant
-- default, so no table rewrite is needed.
ALTER TABLE project_env_vars ADD COLUMN secret INTEGER NOT NULL DEFAULT 0;
