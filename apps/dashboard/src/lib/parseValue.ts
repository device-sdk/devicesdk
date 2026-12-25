/** `21.5` and `true` keep their type; anything else is text. */
export function parseValue(raw: string): number | string | boolean {
  const text = raw.trim();
  if (text === 'true') return true;
  if (text === 'false') return false;
  return text !== '' && Number.isFinite(Number(text)) ? Number(text) : text;
}
