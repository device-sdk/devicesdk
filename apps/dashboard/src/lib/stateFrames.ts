/**
 * Pure helpers for the watcher `state` frames (plans/014).
 *
 * The server broadcasts `{ event: 'state', data: { entity_id, value, source },
 * replay? }` both for live `DEVICE.emitState` calls and, on connect, for the
 * last-known value per entity (replay=true). Keeping the validation here makes
 * it unit-testable without mounting a component or a WebSocket.
 */

export interface StateFrameData {
  entity_id: string;
  value: unknown;
  source: string;
  /** Epoch ms the dashboard received/applied the value (server frames have no timestamp). */
  received_at: number;
  /** Sent again on connect: the device may have reported it long ago. */
  replay?: true;
}

const MAX_ENTITY_ID_LENGTH = 128;

export function isStateFrameData(value: unknown): value is {
  entity_id: string;
  value: unknown;
  source: string;
} {
  if (value === null || typeof value !== 'object') return false;
  const data = value as Record<string, unknown>;
  return (
    typeof data.entity_id === 'string' &&
    data.entity_id.length > 0 &&
    data.entity_id.length <= MAX_ENTITY_ID_LENGTH &&
    typeof data.source === 'string'
  );
}

/**
 * Applies one watcher frame to the entity-state map.
 *
 * Returns a NEW map when the frame is a valid `state` frame (so Vue's ref
 * replacement triggers reactivity), or null when the frame should be ignored.
 * Replay frames are applied exactly like live ones - the map is last-known
 * values, not an event log.
 */
export function applyStateFrame(
  current: ReadonlyMap<string, StateFrameData>,
  frame: { event: string; data?: unknown; replay?: boolean },
  receivedAt: number = Date.now(),
): Map<string, StateFrameData> | null {
  if (frame.event !== 'state' || !isStateFrameData(frame.data)) return null;
  const next = new Map(current);
  next.set(frame.data.entity_id, {
    entity_id: frame.data.entity_id,
    value: frame.data.value,
    source: frame.data.source,
    received_at: receivedAt,
    ...(frame.replay ? { replay: true } : {}),
  });
  return next;
}
