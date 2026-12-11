<template>
  <div class="device-state-panel">
    <div v-if="entities.length === 0" class="state-empty">
      <q-icon name="sensors" size="40px" class="q-mb-sm" />
      <div>No state yet - call DEVICE.emitState() from your script</div>
    </div>

    <template v-else>
      <div class="row q-col-gutter-md q-mb-lg">
        <div
          v-for="row in entities"
          :key="row.entity_id"
          class="col-12 col-sm-6 col-md-4"
        >
          <q-card flat bordered class="state-card">
            <div class="text-caption text-grey-7 font-mono">
              {{ row.entity_id }}
            </div>
            <div class="state-value" :title="displayValue(row.value)">
              {{ displayValue(row.value) }}
            </div>
            <div class="text-caption text-grey-6">
              {{ row.source }}
              <template v-if="row.updated_at">
                · updated {{ relativeTime(row.updated_at) }}
              </template>
            </div>
          </q-card>
        </div>
      </div>

      <div v-if="numericEntities.length > 0" class="state-history">
        <div class="row items-center q-col-gutter-sm q-mb-sm">
          <div class="col-12 col-sm-4">
            <q-select
              v-model="selectedEntity"
              :options="numericEntities"
              label="Numeric entity"
              dense
              outlined
              options-dense
              :disable="historyLoading"
              @update:model-value="fetchHistory"
            />
          </div>
          <div class="col-auto">
            <q-btn-toggle
              v-model="window"
              :options="windowOptions"
              unelevated
              no-caps
              toggle-color="primary"
              color="grey-3"
              text-color="grey-8"
              size="sm"
              :disable="historyLoading"
              @update:model-value="fetchHistory"
            />
          </div>
        </div>

        <MetricsChart
          :option="chartOption"
          :loading="historyLoading"
          :error="historyError"
          :empty="!historyLoading && !historyError && history.length === 0"
          empty-label="No history for this entity in the selected window"
          :aria-label="chartAriaLabel"
        />
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import type { EChartsOption } from 'echarts';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import MetricsChart from '@/components/metrics/MetricsChart.vue';
import { useDeviceStream } from '@/composables/useDeviceStream';
import { stateService, type EntityStateRow } from '@/services/api.service';

const props = defineProps<{ projectId: string; deviceId: string }>();

type StateWindow = '1h' | '12h' | '7d';
const WINDOW_MS: Record<StateWindow, number> = {
  '1h': 60 * 60 * 1000,
  '12h': 12 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
};
const MAX_POINTS = 2000;

const windowOptions = [
  { label: '1h', value: '1h' },
  { label: '12h', value: '12h' },
  { label: '7d', value: '7d' },
];

const latest = ref<Map<string, EntityStateRow>>(new Map());
const selectedEntity = ref<string | null>(null);
const window = ref<StateWindow>('1h');
const history = ref<Array<[number, number]>>([]);
const historyLoading = ref(false);
const historyError = ref(false);

const stream = useDeviceStream(props.projectId, props.deviceId);

const entities = computed(() =>
  [...latest.value.values()].sort((a, b) =>
    a.entity_id.localeCompare(b.entity_id),
  ),
);
const numericEntities = computed(() =>
  entities.value
    .filter((row) => typeof row.value === 'number')
    .map((row) => row.entity_id),
);

const displayValue = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (value === null) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  try {
    const text = JSON.stringify(value) ?? 'undefined';
    return text.length > 60 ? `${text.slice(0, 57)}...` : text;
  } catch {
    return '[unserializable]';
  }
};

const relativeTime = (at: number): string => {
  const seconds = Math.floor((Date.now() - at) / 1000);
  if (seconds < 60) return `${Math.max(seconds, 0)}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
};

const chartOption = computed<EChartsOption>(() => ({
  tooltip: { trigger: 'axis' },
  grid: { left: 48, right: 16, top: 16, bottom: 32 },
  xAxis: { type: 'time' },
  yAxis: { type: 'value', scale: true },
  series: [
    {
      name: selectedEntity.value ?? 'value',
      type: 'line',
      showSymbol: false,
      data: history.value,
    },
  ],
}));

const chartAriaLabel = computed(
  () =>
    `History for ${selectedEntity.value ?? 'the selected entity'} over the last ${window.value}: ${history.value.length} points.`,
);

let fetchController: AbortController | null = null;

async function fetchHistory(): Promise<void> {
  const entity = selectedEntity.value;
  if (!entity) return;
  fetchController?.abort();
  const controller = new AbortController();
  fetchController = controller;
  try {
    historyLoading.value = true;
    historyError.value = false;
    const rows = await stateService.getHistory(
      props.projectId,
      props.deviceId,
      entity,
      { since: Date.now() - WINDOW_MS[window.value], limit: MAX_POINTS },
      controller.signal,
    );
    if (controller.signal.aborted) return;
    history.value = rows.flatMap((row) =>
      typeof row.value === 'number' && row.created_at != null
        ? [[row.created_at, row.value] as [number, number]]
        : [],
    );
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return;
    console.error('Error fetching entity state history:', err);
    historyError.value = true;
  } finally {
    if (fetchController === controller) {
      historyLoading.value = false;
      fetchController = null;
    }
  }
}

async function fetchLatest(): Promise<void> {
  try {
    const rows = await stateService.getLatest(props.projectId, props.deviceId);
    if (rows.length > 0) {
      const next = new Map(latest.value);
      for (const row of rows) next.set(row.entity_id, row);
      latest.value = next;
    }
  } catch (err) {
    console.error('Error fetching entity state:', err);
  }
}

// Live and replayed `state` frames carry no server timestamp; the composable
// stamps received_at when it applies them. received_at only advances for the
// entity that received the frame, so a replaced map appends exactly one point
// per new value (never the whole map again).
const lastAppliedAt = new Map<string, number>();

watch(
  () => stream.entityStates.value,
  (frames) => {
    if (frames.size === 0) return;
    const next = new Map(latest.value);
    for (const frame of frames.values()) {
      next.set(frame.entity_id, {
        entity_id: frame.entity_id,
        value: frame.value,
        source: frame.source,
        updated_at: frame.received_at,
      });
      const applied = lastAppliedAt.get(frame.entity_id) ?? 0;
      if (frame.received_at <= applied) continue;
      lastAppliedAt.set(frame.entity_id, frame.received_at);
      if (
        frame.entity_id === selectedEntity.value &&
        typeof frame.value === 'number'
      ) {
        const points: Array<[number, number]> = [
          ...history.value,
          [frame.received_at, frame.value],
        ];
        history.value = points.slice(-MAX_POINTS);
      }
    }
    latest.value = next;
  },
);

// Pick the first numeric entity (or keep the current one while it stays valid)
// once the latest values arrive.
watch(numericEntities, (names) => {
  if (selectedEntity.value && names.includes(selectedEntity.value)) return;
  selectedEntity.value = names[0] ?? null;
  if (selectedEntity.value) void fetchHistory();
});

// The panel stays mounted when navigating between devices; reset and refetch.
watch(
  () => [props.projectId, props.deviceId],
  () => {
    latest.value = new Map();
    selectedEntity.value = null;
    history.value = [];
    lastAppliedAt.clear();
    void fetchLatest();
  },
);

onMounted(() => {
  void fetchLatest();
  stream.connect();
});

onUnmounted(() => {
  fetchController?.abort();
  stream.disconnect();
});
</script>

<style scoped lang="scss">
.device-state-panel {
  .state-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 48px 0;
    color: var(--q-grey-6);
  }

  .state-card {
    padding: 12px 16px;
    border-radius: 8px;
  }

  .state-value {
    font-size: 1.35rem;
    font-weight: 600;
    margin: 2px 0 4px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}
</style>
