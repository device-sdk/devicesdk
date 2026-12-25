<template>
  <div class="device-metrics">
    <header class="page-header items-center">
      <h1 class="page-title">Metrics</h1>
      <q-btn-toggle
        v-model="window"
        :options="windowOptions"
        unelevated
        :disable="loading"
        @update:model-value="fetchMetrics"
      />
    </header>

    <div class="stats">
      <div class="stat">
        <div class="stat__label">Messages received</div>
        <div class="stat__value">{{ formatCount(totals.messages_in) }}</div>
      </div>
      <div class="stat">
        <div class="stat__label">Messages sent</div>
        <div class="stat__value">{{ formatCount(totals.messages_out) }}</div>
      </div>
      <div class="stat">
        <div class="stat__label">Connected</div>
        <div class="stat__value">{{ formatDuration(totals.connected_seconds) }}</div>
      </div>
      <div class="stat">
        <div class="stat__label">Cron fires</div>
        <div class="stat__value">{{ formatCount(totals.cron_fires) }}</div>
      </div>
    </div>

    <section class="card card__body section">
      <h2 class="card__title q-mb-md">Messages</h2>
      <MetricsChart
        :option="messagesOption"
        :loading="loading"
        :error="!loading && error"
        :empty="!loading && !error && isEmpty"
        :aria-label="chartAriaLabel"
      />
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useQuasar } from 'quasar';
import MetricsChart from '@/components/metrics/MetricsChart.vue';
import {
  buildDeviceMessagesOption,
  formatCount,
  formatDuration,
} from '@/lib/metricsFormat';
import {
  metricsService,
  type MetricsWindow,
  type UsageBucket,
  type UsageTotals,
} from '@/services/api.service';

const props = defineProps<{ projectId: string; deviceId: string }>();

const $q = useQuasar();

const windowOptions = [
  { label: '1h', value: '1h' },
  { label: '12h', value: '12h' },
  { label: '7d', value: '7d' },
];

const EMPTY_TOTALS: UsageTotals = {
  messages_in: 0,
  messages_out: 0,
  bytes_in: 0,
  bytes_out: 0,
  cron_fires: 0,
  connected_seconds: 0,
};

const window = ref<MetricsWindow>('1h');
const loading = ref(true);
const error = ref(false);
const series = ref<UsageBucket[]>([]);
const totals = ref<UsageTotals>({ ...EMPTY_TOTALS });

const isEmpty = computed(() => series.value.length === 0);
const messagesOption = computed(() => buildDeviceMessagesOption(series.value));
const chartAriaLabel = computed(
  () =>
    `Messages over the selected ${window.value} window: ` +
    `${formatCount(totals.value.messages_in)} received, ` +
    `${formatCount(totals.value.messages_out)} sent.`,
);

// Cancels an in-flight fetch when the device or window changes, so a slow
// response for the previous device can't clobber the new device's chart.
let fetchController: AbortController | null = null;

const fetchMetrics = async () => {
  fetchController?.abort();
  const controller = new AbortController();
  fetchController = controller;
  try {
    loading.value = true;
    error.value = false;
    const data = await metricsService.getDevice(
      props.projectId,
      props.deviceId,
      window.value,
      controller.signal,
    );
    if (controller.signal.aborted) return;
    series.value = data.series ?? [];
    totals.value = data.totals ?? { ...EMPTY_TOTALS };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return;
    console.error('Error fetching device metrics:', err);
    error.value = true;
    const message = err instanceof Error ? err.message : 'Failed to load metrics';
    $q.notify({ type: 'negative', message });
  } finally {
    if (fetchController === controller) {
      loading.value = false;
      fetchController = null;
    }
  }
};

// This panel stays mounted when navigating between devices of the same route;
// refetch for the new ids instead of showing the previous device's chart.
watch(
  () => [props.projectId, props.deviceId],
  () => {
    void fetchMetrics();
  },
);

onMounted(fetchMetrics);
onUnmounted(() => {
  fetchController?.abort();
});
</script>

