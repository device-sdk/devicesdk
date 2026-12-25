<template>
  <div class="project-metrics">
    <header class="page-header items-center">
      <h1 class="page-title">Analytics</h1>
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
        <div class="stat__label">Messages</div>
        <div class="stat__value">{{ formatCount(totalMessages) }}</div>
      </div>
      <div class="stat">
        <div class="stat__label">Cron fires</div>
        <div class="stat__value">{{ formatCount(totals.cron_fires) }}</div>
      </div>
      <div class="stat">
        <div class="stat__label">Active devices</div>
        <div class="stat__value">{{ rankedDevices.length }}</div>
      </div>
    </div>

    <section class="card card__body section">
      <h2 class="card__title q-mb-md">Messages per device</h2>
      <MetricsChart
        :option="messagesOption"
        :loading="loading"
        :error="!loading && error"
        :empty="!loading && !error && noDeviceUsage"
        empty-label="No device usage for this period yet"
        :aria-label="`Messages per device over the ${window} window: ${formatCount(totalMessages)} total.`"
      />
    </section>

    <section v-if="rankedDevices.length" class="section">
      <h2 class="section-title q-mb-md">Most active devices</h2>
      <q-table
        flat
        :rows="rankedDevices"
        :columns="columns"
        row-key="device_id"
        hide-pagination
        :pagination="{ rowsPerPage: 0 }"
      />
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useQuasar } from 'quasar';
import MetricsChart from '@/components/metrics/MetricsChart.vue';
import {
  buildProjectMessagesOption,
  formatCount,
} from '@/lib/metricsFormat';
import {
  metricsService,
  type MetricsWindow,
  type ProjectDeviceMetrics,
  type UsageTotals,
} from '@/services/api.service';

const props = defineProps<{ projectId: string }>();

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

const columns = [
  { name: 'name', label: 'Device', field: 'name', align: 'left' as const },
  {
    name: 'messages',
    label: 'Messages',
    align: 'right' as const,
    field: (r: ProjectDeviceMetrics) =>
      r.totals.messages_in + r.totals.messages_out,
    format: (v: number) => formatCount(v),
    sortable: true,
  },
  {
    name: 'cron_fires',
    label: 'Cron fires',
    align: 'right' as const,
    field: (r: ProjectDeviceMetrics) => r.totals.cron_fires,
    format: (v: number) => formatCount(v),
    sortable: true,
  },
];

const window = ref<MetricsWindow>('12h');
const loading = ref(true);
const error = ref(false);
const devices = ref<ProjectDeviceMetrics[]>([]);
const totals = ref<UsageTotals>({ ...EMPTY_TOTALS });

const totalMessages = computed(
  () => totals.value.messages_in + totals.value.messages_out,
);
const noDeviceUsage = computed(() =>
  devices.value.every((d) => d.series.length === 0),
);
const messagesOption = computed(() => buildProjectMessagesOption(devices.value));

// Highest-usage devices first, dropping those with no usage in the window.
const rankedDevices = computed(() =>
  [...devices.value]
    .filter((d) => d.totals.messages_in + d.totals.messages_out > 0)
    .sort(
      (a, b) =>
        b.totals.messages_in +
        b.totals.messages_out -
        (a.totals.messages_in + a.totals.messages_out),
    )
    .map((d) => ({ ...d, name: d.name || d.device_id })),
);

// Cancels an in-flight fetch when the project or window changes, so a slow
// response for the previous project can't clobber the new project's chart.
let fetchController: AbortController | null = null;

const fetchMetrics = async () => {
  fetchController?.abort();
  const controller = new AbortController();
  fetchController = controller;
  try {
    loading.value = true;
    error.value = false;
    const data = await metricsService.getProject(
      props.projectId,
      window.value,
      controller.signal,
    );
    if (controller.signal.aborted) return;
    devices.value = data.devices ?? [];
    totals.value = data.totals ?? { ...EMPTY_TOTALS };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return;
    console.error('Error fetching project metrics:', err);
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

// Refetch when the project prop changes (the panel can stay mounted across
// project routes) instead of showing the previous project's chart.
watch(
  () => props.projectId,
  () => {
    void fetchMetrics();
  },
);

onMounted(fetchMetrics);
onUnmounted(() => {
  fetchController?.abort();
});
</script>

