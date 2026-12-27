<template>
  <MetricsChart
    :option="option"
    :loading="loading"
    :error="failed"
    :empty="lines.every((line) => line.length === 0)"
    empty-label="No numbers in this time"
    :aria-label="`${title}, ${lines.flat().length} points`"
    :height="220"
  />
</template>

<script setup lang="ts">
import type { EChartsOption } from 'echarts';
import { computed, onUnmounted, ref, watch } from 'vue';
import MetricsChart from '@/components/metrics/MetricsChart.vue';
import type { DeviceFeed } from '@/lib/panelCards';
import { stateService, type PanelCard } from '@/services/api.service';

const props = defineProps<{
  projectId: string;
  card: Extract<PanelCard, { type: 'chart' }>;
  title: string;
  feeds: Record<string, DeviceFeed>;
}>();

const MAX_POINTS = 2000;
/** Points per line that a chart of this size can show. */
const DETAIL = 400;

type Point = [number, number];
const lines = ref<Point[][]>([]);
const loading = ref(true);
const failed = ref(false);
let controller: AbortController | null = null;

const name = ({ device, entity }: { device: string; entity: string }) => {
  const sameEntity = props.card.series.every((s) => s.entity === entity);
  const sameDevice = props.card.series.every((s) => s.device === device);
  if (sameEntity) return device;
  return sameDevice ? entity : `${device} ${entity}`;
};

const option = computed<EChartsOption>(() => ({
  tooltip: {
    trigger: 'axis',
    valueFormatter: (value) =>
      typeof value === 'number' ? `${Number(value.toFixed(2))} ${props.card.unit ?? ''}` : '-',
  },
  ...(props.card.series.length > 1 ? { legend: { top: 0, left: 0 } } : {}),
  grid: { left: 4, right: 8, top: props.card.series.length > 1 ? 32 : 8, bottom: 0, containLabel: true },
  xAxis: { type: 'time' },
  yAxis: { type: 'value', scale: true },
  series: props.card.series.map((series, i) => ({
    name: name(series),
    type: 'line',
    showSymbol: false,
    data: lines.value[i] ?? [],
  })),
}));

const since = () => Date.now() - props.card.hours * 3_600_000;

async function load() {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  loading.value = true;
  failed.value = false;
  try {
    const loaded = await Promise.all(
      props.card.series.map(async ({ device, entity }) => {
        const rows = await stateService.getHistory(
          props.projectId,
          device,
          entity,
          { since: since(), limit: MAX_POINTS, downsample: DETAIL },
          current.signal,
        );
        return rows.flatMap((row): Point[] =>
          typeof row.value === 'number' && row.created_at != null ? [[row.created_at, row.value]] : [],
        );
      }),
    );
    if (!current.signal.aborted) lines.value = loaded;
  } catch {
    if (!current.signal.aborted) failed.value = true;
  } finally {
    if (controller === current) loading.value = false;
  }
}

watch(() => JSON.stringify([props.projectId, props.card.series, props.card.hours]), load, { immediate: true });

// Live values go to the end of the line.
watch(
  () => props.card.series.map(({ device, entity }) => props.feeds[device]?.values.get(entity)),
  (values) => {
    if (loading.value) return;
    const start = since();
    lines.value = props.card.series.map((_, i) => {
      const line = lines.value[i] ?? [];
      const live = values[i];
      if (typeof live?.value !== 'number' || live.at <= (line.at(-1)?.[0] ?? 0)) return line;
      return [...line.filter(([at]) => at >= start), [live.at, live.value] as Point];
    });
  },
);

onUnmounted(() => controller?.abort());
</script>
