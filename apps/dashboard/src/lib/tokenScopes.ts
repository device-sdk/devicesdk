/**
 * Token scope metadata shared by the Tokens page and the create dialog.
 * Mirrors the server's scope model (apps/server/src/foundation/scopes.ts):
 * `admin` implies every other scope and is stored alone.
 */
export type TokenScope = 'read' | 'write' | 'hardware' | 'admin';

export interface TokenScopeOption {
  value: TokenScope;
  label: string;
  description: string;
  /** More powerful than the defaults; rendered with a warning. */
  danger?: boolean;
  warning?: string;
}

export const TOKEN_SCOPE_OPTIONS: TokenScopeOption[] = [
  {
    value: 'read',
    label: 'read',
    description: 'Read projects, devices, logs, metrics and env var keys.',
  },
  {
    value: 'write',
    label: 'write',
    description:
      'Create/update projects, devices, env vars and script versions, upload and deploy scripts.',
  },
  {
    value: 'hardware',
    label: 'hardware',
    description:
      'Send physical commands to devices (GPIO, I2C, reboot, ...) and download firmware.',
    danger: true,
    warning: 'Can actuate physical hardware.',
  },
  {
    value: 'admin',
    label: 'admin',
    description:
      'Everything above, plus deleting projects/devices/account and managing tokens and the password.',
    danger: true,
    warning: 'Full account control.',
  },
];

export const DEFAULT_TOKEN_SCOPES: TokenScope[] = ['read', 'write'];

export function scopeOption(scope: string): TokenScopeOption | undefined {
  return TOKEN_SCOPE_OPTIONS.find((option) => option.value === scope);
}

/** Colour of the badge of a scope; the more it allows, the louder. */
export function scopeBadgeClass(scope: string): string {
  switch (scope) {
    case 'admin':
      return 'badge--red';
    case 'hardware':
      return 'badge--amber';
    case 'write':
      return 'badge--blue';
    default:
      return '';
  }
}
