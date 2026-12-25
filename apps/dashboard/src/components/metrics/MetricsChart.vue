<template>
  <div class="metrics-chart" :style="{ height: `${height}px` }" role="img" :aria-label="ariaLabel || emptyLabel">
    <div v-if="loading" class="metrics-chart__overlay"><q-spinner size="24px" /></div>
    <div v-else-if="error" class="metrics-chart__overlay text-negative">Couldn't load usage data</div>
    <div v-else-if="empty" class="metrics-chart__overlay">{{ emptyLabel }}</div>
    <v-chart v-else :key="String($q.dark.isActive)" :option="option" :theme="theme" autoresize />
  </div>
</template>

<script setup lang="ts">
import { useQuasar } from 'quasar';
import type { EChartsOption } from 'echarts';
import { computed } from 'vue';
import VChart from 'vue-echarts';
// Side-effect import: registers the renderer/charts/components VChart needs.
import { chartTheme } from '@/lib/echarts';

withDefaults(
  defineProps<{
    option: EChartsOption;
    loading?: boolean;
    empty?: boolean;
    error?: boolean;
    emptyLabel?: string;
    /** Text alternative for screen readers (the canvas itself is invisible to AT). */
    ariaLabel?: string;
    height?: number;
  }>(),
  {
    loading: false,
    empty: false,
    error: false,
    emptyLabel: 'No usage data for this period yet',
    ariaLabel: '',
    height: 280,
  },
);

const $q = useQuasar();
const theme = computed(() => chartTheme($q.dark.isActive));
</script>

<style scoped lang="scss">
.metrics-chart {
  position: relative;
  width: 100%;

  &__overlay {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-muted);
  }
}
</style>
