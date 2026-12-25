/** `21.5` and `true` keep their type; anything else is text. */
export function parseValue(raw: string): number | string | boolean {
  const text = raw.trim();
  if (text === 'true') return true;
  if (text === 'false') return false;
  return text !== '' && Number.isFinite(Number(text)) ? Number(text) : text;
}

/** `0.5, "on", {"r": 255}`; text without quotes is accepted too. */
export function parseArguments(raw: string): unknown[] {
  try {
    return JSON.parse(`[${raw}]`) as unknown[];
  } catch {
    return raw.split(',').map(parseValue);
  }
}
