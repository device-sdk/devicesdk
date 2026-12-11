import { describe, expect, it } from 'vitest';
import { isAllowedRedirectUrl } from '@/lib/redirect';

describe('isAllowedRedirectUrl', () => {
  it('allows http(s) URLs on allowed hosts', () => {
    expect(isAllowedRedirectUrl('https://devicesdk.com/account')).toBe(true);
    expect(isAllowedRedirectUrl('http://localhost:9000/x')).toBe(true);
    expect(isAllowedRedirectUrl('https://app.devicesdk.com/')).toBe(true);
  });

  it('rejects non-web protocols even on an allowed host', () => {
    expect(isAllowedRedirectUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedRedirectUrl('data:text/html,<script>1</script>')).toBe(false);
    expect(isAllowedRedirectUrl('mailto:hello@devicesdk.com')).toBe(false);
    expect(isAllowedRedirectUrl('ftp://devicesdk.com/file')).toBe(false);
  });

  it('rejects other hosts and malformed values', () => {
    expect(isAllowedRedirectUrl('https://evil.example/')).toBe(false);
    expect(isAllowedRedirectUrl('not a url')).toBe(false);
  });
});
