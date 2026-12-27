import type { PanelCard } from '@/services/api.service';

/** What the panel knows of a device, live. */
export interface DeviceFeed {
  online: boolean;
  /** Last value of each entity, and when it arrived here. */
  values: Map<string, { value: unknown; at: number }>;
}

/** The entities that a card shows. */
export function cardSeries(card: PanelCard): { device: string; entity: string }[] {
  if (card.type === 'chart') return card.series;
  return 'entity' in card ? [{ device: card.device, entity: card.entity }] : [];
}

export function cardDevices(card: PanelCard): string[] {
  return card.type === 'chart' ? card.series.map((s) => s.device) : [card.device];
}

export function cardTitle(card: PanelCard): string {
  if (card.title) return card.title;
  if (card.type === 'button') return card.method;
  return [...new Set(cardSeries(card).map((s) => s.entity))].join(', ');
}

const ON = new Set<unknown>([true, 1, 'on', 'high', 'true', '1', 'open']);

export function isOn(value: unknown): boolean {
  return ON.has(typeof value === 'string' ? value.toLowerCase() : value);
}

/** `21.456789` is `21.46`; objects are JSON. */
export function formatPanelValue(value: unknown, unit = ''): string {
  if (value === undefined || value === null) return '-';
  let text: string;
  if (typeof value === 'number') text = String(Number(value.toFixed(2)));
  else if (typeof value === 'boolean') text = value ? 'On' : 'Off';
  else text = typeof value === 'string' ? value : JSON.stringify(value);
  return unit ? `${text} ${unit}` : text;
}
