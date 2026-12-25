<template>
  <div class="device-state-panel">
    <header class="page-header">
      <div>
        <h1 class="page-title">State</h1>
        <p class="page-subtitle">The last value of everything that the device reports, live.</p>
      </div>
    </header>

    <div v-if="!loaded && entities.length === 0" class="loading"><q-spinner size="24px" /></div>
    <div v-else-if="entities.length === 0" class="card">
      <EmptyState icon="sensors" title="No state yet">
        Call <code>DEVICE.emitState()</code> from your script
      </EmptyState>
    </div>

    <template v-else>
      <div class="values">
        <div v-for="row in entities" :key="row.entity_id" class="card value">
          <div class="stat__label font-mono ellipsis">{{ row.entity_id }}</div>
          <div class="stat__value" :title="displayValue(row.value)">{{ displayValue(row.value) }}</div>
          <div class="stat__note">
            {{ row.source }}<template v-if="row.updated_at"> · {{ relativeTime(row.updated_at) }}</template>
          </div>
        </div>
      </div>

      <section v-if="numericEntities.length > 0" class="card card__body section">
        <div class="toolbar justify-between">
          <q-select
            v-model="selectedEntity"
            :options="numericEntities"
            aria-label="Numeric entity"
            outlined
            style="min-width: 200px"
            :disable="historyLoading"
            @update:model-value="fetchHistory"
          />
          <q-btn-toggle
            v-model="window"
            :options="windowOptions"
            unelevated
            :disable="historyLoading"
            @update:model-value="fetchHistory"
          />
        </div>

        <MetricsChart
          :option="chartOption"
          :loading="historyLoading"
          :error="historyError"
          :empty="!historyLoading && !historyError && history.length === 0"
          empty-label="No history for this entity in the selected window"
          :aria-label="chartAriaLabel"
        />
      </section>
    </template>
  </div>
</template>

<script setup lang="ts">
import EmptyState from '@/components/EmptyState.vue';
import type { EChartsOption } from 'echarts';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import MetricsChart from '@/components/metrics/MetricsChart.vue';
import { useDeviceStream } from '@/composables/useDeviceStream';
import { relativeTime } from '@/lib/time';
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
const loaded = ref(false);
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

const chartOption = computed<EChartsOption>(() => ({
  tooltip: { trigger: 'axis' },
  grid: { left: 40, right: 20, top: 16, bottom: 28 },
  xAxis: { type: 'time' },
  yAxis: { type: 'value', scale: true },
  series: [
    {
      name: selectedEntity.value ?? 'value',
      type: 'line',
      showSymbol: false,
      areaStyle: { opacity: 0.06 },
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
  } finally {
    loaded.value = true;
  }
}

// Live and replayed `state` frames carry no server timestamp; the composable
// stamps received_at when it applies them. received_at only advances for the
// entity that received the frame, so a replaced map appends exactly one point
// per new value (never the whole map again).
const lastAppliedAt = new Map<string, number>();
let refetchTimer: ReturnType<typeof setTimeout> | undefined;

watch(
  () => stream.entityStates.value,
  (frames) => {
    if (frames.size === 0) return;
    const next = new Map(latest.value);
    for (const frame of frames.values()) {
      if (frame.replay) {
        // Without the time of the value; the API has it.
        if (frame.received_at > (lastAppliedAt.get(frame.entity_id) ?? 0)) {
          lastAppliedAt.set(frame.entity_id, frame.received_at);
          clearTimeout(refetchTimer);
          refetchTimer = setTimeout(() => void fetchLatest(), 100);
        }
        continue;
      }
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
  clearTimeout(refetchTimer);
  fetchController?.abort();
  stream.disconnect();
});
</script>


<style scoped lang="scss">
.values {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 16px;
}

.value {
  min-width: 0;
  padding: 16px 20px;
}
</style>
