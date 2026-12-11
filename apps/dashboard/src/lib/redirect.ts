const ALLOWED_HOSTNAMES = ['localhost', '127.0.0.1', 'devicesdk.com'];
const ALLOWED_SUFFIX = '.devicesdk.com';

function currentHostname(): string {
  if (typeof window === 'undefined') return '';
  return window.location.hostname;
}

/**
 * Validates that a redirect URL points to an allowed destination.
 * Allows the current dashboard origin (so self-hosters on custom domains work),
 * localhost/127.0.0.1, and *.devicesdk.com for backwards compatibility.
 */
export function isAllowedRedirectUrl(redirectUrl: string): boolean {
  try {
    const url = new URL(redirectUrl);
    // Only web navigations: a `mailto:`/`javascript:`/custom-scheme value
    // could otherwise pass the hostname check (or throw) and be navigated to.
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    const h = url.hostname;
    return (
      h === currentHostname() ||
      ALLOWED_HOSTNAMES.includes(h) ||
      h.endsWith(ALLOWED_SUFFIX)
    );
  } catch {
    return false;
  }
}

/**
 * Bounce to the login page with the expired-session marker. The destination is
 * derived from VUE_ROUTER_BASE (the same value passed to the router's
 * createWebHistory) instead of document.baseURI, which is the *current* page
 * URL and would produce `<current-path>/login` on non-root pages - a dead-end
 * that hits the catch-all route.
 */
export function redirectToLogin(): void {
  const base = (process.env.VUE_ROUTER_BASE ?? '').replace(/\/$/, '');
  window.location.href = `${base}/login?expired=true`;
}
