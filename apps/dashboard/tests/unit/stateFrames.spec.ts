import { describe, expect, it } from 'vitest';
import {
  applyStateFrame,
  isStateFrameData,
  type StateFrameData,
} from '@/lib/stateFrames';

const frame = (data: unknown, event = 'state') => ({ event, data });

describe('state frame handling', () => {
  it('creates an entry from a valid state frame', () => {
    const map = applyStateFrame(
      new Map(),
      frame({ entity_id: 'temperature', value: 21.5, source: 'user' }),
      1_000,
    );
    expect(map).not.toBeNull();
    expect(map?.get('temperature')).toEqual({
      entity_id: 'temperature',
      value: 21.5,
      source: 'user',
      received_at: 1_000,
    });
  });

  it('overwrites an existing entity and leaves others untouched', () => {
    const initial = new Map<string, StateFrameData>([
      [
        'temperature',
        {
          entity_id: 'temperature',
          value: 20,
          source: 'user',
          received_at: 1,
        },
      ],
      [
        'humidity',
        { entity_id: 'humidity', value: 40, source: 'user', received_at: 1 },
      ],
    ]);
    const map = applyStateFrame(
      initial,
      frame({ entity_id: 'temperature', value: 22, source: 'user' }),
      2_000,
    );
    expect(map?.get('temperature')?.value).toBe(22);
    expect(map?.get('humidity')?.value).toBe(40);
    // A new map is returned so Vue refs react.
    expect(map).not.toBe(initial);
    expect(initial.get('temperature')?.value).toBe(20);
  });

  it('ignores non-state events', () => {
    expect(
      applyStateFrame(new Map(), frame({ entity_id: 'x', value: 1, source: 'user' }, 'log')),
    ).toBeNull();
  });

  it('ignores malformed payloads', () => {
    expect(applyStateFrame(new Map(), frame(null))).toBeNull();
    expect(applyStateFrame(new Map(), frame('nope'))).toBeNull();
    expect(
      applyStateFrame(new Map(), frame({ value: 1, source: 'user' })),
    ).toBeNull();
    expect(
      applyStateFrame(
        new Map(),
        frame({ entity_id: 'x', value: 1, source: undefined }),
      ),
    ).toBeNull();
    expect(
      applyStateFrame(
        new Map(),
        frame({ entity_id: 'x'.repeat(129), value: 1, source: 'user' }),
      ),
    ).toBeNull();
  });

  it('marks replay frames, whose value may be old', () => {
    const live = applyStateFrame(
      new Map(),
      frame({ entity_id: 'temperature', value: 21, source: 'user' }),
      1_000,
    );
    const replay = applyStateFrame(
      new Map(),
      {
        event: 'state',
        data: { entity_id: 'temperature', value: 21, source: 'user' },
        replay: true,
      },
      1_000,
    );
    expect(live?.get('temperature')).not.toHaveProperty('replay');
    expect(replay?.get('temperature')).toEqual({
      ...live?.get('temperature'),
      replay: true,
    });
  });

  it('validates the payload shape with the exported guard', () => {
    expect(isStateFrameData({ entity_id: 'a', value: 1, source: 'user' })).toBe(
      true,
    );
    expect(isStateFrameData({ entity_id: '', value: 1, source: 'user' })).toBe(
      false,
    );
    expect(isStateFrameData(null)).toBe(false);
  });
});
