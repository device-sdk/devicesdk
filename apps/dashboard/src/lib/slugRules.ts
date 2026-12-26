/** Validation of the slug field of projects and devices, for `q-input`. */
export const slugRules = (kind: string) => [
  (value: string) => !!value || `${kind} slug is required`,
  (value: string) => value.length <= 32 || 'Must be 1-32 characters',
  (value: string) =>
    /^[a-z][a-z0-9-]*$/.test(value) ||
    'Must start with a letter, only lowercase letters, numbers, and hyphens',
];
