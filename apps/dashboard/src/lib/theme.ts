import { Dark } from 'quasar';

export type Theme = 'auto' | 'light' | 'dark';

export const THEMES: { value: Theme; label: string; icon: string }[] = [
  { value: 'auto', label: 'System', icon: 'theme_auto' },
  { value: 'light', label: 'Light', icon: 'theme_light' },
  { value: 'dark', label: 'Dark', icon: 'theme_dark' },
];

const KEY = 'devicesdk-theme';

export function savedTheme(): Theme {
  const value = localStorage.getItem(KEY);
  return value === 'light' || value === 'dark' ? value : 'auto';
}

export function applyTheme(theme: Theme): void {
  localStorage.setItem(KEY, theme);
  Dark.set(theme === 'auto' ? 'auto' : theme === 'dark');
}
