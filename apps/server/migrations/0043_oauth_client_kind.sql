-- Migration number: 0043    2026-12-21
-- OAuth Client ID Metadata Documents (plans/024 F5.3): distinguish DCR rows
-- from CIMD rows so token/authorize lookups never fall back between the two
-- mechanisms. Existing rows are dynamic client registrations.
ALTER TABLE oauth_clients
ADD COLUMN kind TEXT NOT NULL DEFAULT 'dcr' CHECK (kind IN ('dcr', 'cimd'));
