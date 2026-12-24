import type { DeviceFirmware } from '@/services/api.service';

/** `1.2.0+0000000042` -> `1.2.0 (build 42)`; other formats are kept as is. */
export function formatVersion(version: string | null, build?: number): string {
  const match = version?.match(/^(.+)\+(\d+)$/);
  if (match) return `${match[1]} (build ${Number(match[2])})`;
  if (version) return version;
  return build === undefined ? 'Unknown' : `Build ${build}`;
}

const FAILURES: Record<string, string> = {
  failed: 'The last update failed',
  rolled_back: 'The last update did not start correctly and was rolled back',
};

/** What the last attempt left behind, or null when there is nothing to say. */
export function attemptProblem(device: DeviceFirmware): string | null {
  const attempt = device.last_attempt;
  const text = attempt && device.state !== 'updating' && FAILURES[attempt.status];
  if (!text) return null;
  return attempt.result_code ? `${text}: ${attempt.result_code}` : text;
}

const PHASES: Record<string, string> = {
  offered: 'Waiting for the device',
  downloading: 'Downloading',
};

export function updatePhase(device: DeviceFirmware): string {
  return PHASES[device.last_attempt?.status ?? 'offered'] ?? 'Restarting';
}
