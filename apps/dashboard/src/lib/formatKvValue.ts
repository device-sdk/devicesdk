/**
 * Formats a raw KV value (as returned by the server) for display.
 *
 * Values are stored as JSON text by device scripts. Valid JSON is pretty
 * printed; anything else (or a value truncated mid-JSON by the server) is
 * shown raw so no data is hidden or silently transformed.
 */
export function formatKvValue(raw: string | null): string {
  if (raw === null) return 'null';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

/** Short single-line preview for table cells. */
export function kvPreview(formatted: string, maxLength = 140): string {
  const compact = formatted.replace(/\s+/g, ' ').trim();
  return compact.length > maxLength ? `${compact.slice(0, maxLength - 1)}...` : compact;
}
