/**
 * Fixed limits for OAuth Client ID Metadata Document fetching
 * (draft-ietf-oauth-client-id-metadata-document-03, sections 6.2 and 10.11).
 */
export const CIMD_TIMEOUT_MS = 5000;
export const CIMD_MAX_BYTES = 5120;
export const CIMD_CACHE_MIN_TTL_SECONDS = 60;
export const CIMD_CACHE_MAX_TTL_SECONDS = 24 * 60 * 60;
export const CIMD_CACHE_DEFAULT_TTL_SECONDS = 60 * 60;
export const CIMD_RATE_WINDOW_MS = 60_000;
/** Hard cap for the in-memory rate-limit window map. */
export const CIMD_MAX_RATE_WINDOWS = 20_000;
export const CIMD_DEFAULT_MAX_CONCURRENCY = 8;
export const CIMD_DEFAULT_CACHE_MAX_ENTRIES = 256;
export const CIMD_DEFAULT_RATE_PER_URL_PER_MIN = 20;
export const CIMD_DEFAULT_RATE_PER_HOST_PER_MIN = 60;
export const CIMD_DEFAULT_RATE_GLOBAL_PER_MIN = 240;
export const CIMD_DEFAULT_RATE_PER_IP_PER_MIN = 60;
