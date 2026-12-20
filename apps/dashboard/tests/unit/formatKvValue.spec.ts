import { describe, expect, it } from 'vitest';
import { formatKvValue, kvPreview } from '@/lib/formatKvValue';

describe('formatKvValue', () => {
  it('renders null as "null"', () => {
    expect(formatKvValue(null)).toBe('null');
  });

  it('pretty-prints JSON objects and arrays', () => {
    expect(formatKvValue('{"mode":"auto","n":2}')).toBe(
      '{\n  "mode": "auto",\n  "n": 2\n}',
    );
    expect(formatKvValue('[1,2]')).toBe('[\n  1,\n  2\n]');
  });

  it('returns plain non-JSON strings raw', () => {
    expect(formatKvValue('not json {')).toBe('not json {');
  });

  it('renders JSON scalars cleanly', () => {
    expect(formatKvValue('42')).toBe('42');
    expect(formatKvValue('"online"')).toBe('"online"');
    expect(formatKvValue('true')).toBe('true');
  });

  it('builds a compact bounded preview', () => {
    expect(kvPreview('{\n  "a": 1\n}')).toBe('{ "a": 1 }');
    expect(kvPreview('x'.repeat(200), 20)).toBe(`${'x'.repeat(19)}...`);
  });
});
