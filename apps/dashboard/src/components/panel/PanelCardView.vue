<template>
  <article class="card panel-card" :class="{ 'panel-card--wide': card.type === 'chart' }">
    <header class="panel-card__head">
      <h2 class="panel-card__title ellipsis" :title="title">{{ title }}</h2>
      <slot name="actions">
        <span v-if="problem" class="badge">{{ problem }}</span>
      </slot>
    </header>

    <PanelChart
      v-if="card.type === 'chart'"
      :project-id="projectId"
      :card="card"
      :title="title"
      :feeds="feeds"
    />

    <div v-else-if="card.type === 'value'" class="stat__value" :title="formatPanelValue(value)">
      {{ formatPanelValue(value, card.unit) }}
    </div>

    <q-btn
      v-else-if="card.type === 'button'"
      outline
      class="full-width"
      label="Run"
      :aria-label="title"
      :loading="busy"
      :disable="disabled"
      @click="call(card.args)"
    />

    <div v-else-if="card.type === 'switch'" class="panel-card__switch">
      <span class="stat__value">{{ value === undefined ? '-' : isOn(shown) ? 'On' : 'Off' }}</span>
      <q-toggle
        :model-value="isOn(shown)"
        :disable="disabled || busy"
        :aria-label="title"
        @update:model-value="(on: boolean) => set(on)"
      />
    </div>

    <template v-else>
      <div class="stat__value">{{ formatPanelValue(shown, card.unit) }}</div>
      <q-slider
        :model-value="typeof shown === 'number' ? shown : card.min"
        :min="card.min"
        :max="card.max"
        :step="card.step"
        :disable="disabled"
        :aria-label="title"
        @update:model-value="(next) => (pending = next)"
        @change="(next: number) => set(next)"
      />
    </template>

    <div v-if="card.type !== 'chart'" class="stat__note ellipsis">{{ card.device }}</div>
  </article>
</template>

<script setup lang="ts">
import { useQuasar } from 'quasar';
import { computed, onUnmounted, ref, watch } from 'vue';
import PanelChart from '@/components/panel/PanelChart.vue';
import { useProjectRole } from '@/composables/useProjectRole';
import {
  cardDevices,
  cardSeries,
  cardTitle,
  formatPanelValue,
  isOn,
  type DeviceFeed,
} from '@/lib/panelCards';
import { methodService, type PanelCard } from '@/services/api.service';

const props = defineProps<{
  projectId: string;
  card: PanelCard;
  feeds: Record<string, DeviceFeed>;
  /** Slugs of the devices that exist. */
  devices: string[];
  editing?: boolean;
}>();
const { canEdit } = useProjectRole();

/** A script that does not report the new value gets the old one shown again. */
const PENDING_MS = 5000;

const $q = useQuasar();
const busy = ref(false);
/** What the user chose, until the device reports it. */
const pending = ref<unknown>(undefined);
let timer: ReturnType<typeof setTimeout> | undefined;

const title = computed(() => cardTitle(props.card));
const state = computed(() => {
  const [first] = cardSeries(props.card);
  return first && props.feeds[first.device]?.values.get(first.entity);
});
const value = computed(() => state.value?.value);
const shown = computed(() => (pending.value === undefined ? value.value : pending.value));

const problem = computed(() => {
  const devices = cardDevices(props.card);
  if (devices.some((device) => !props.devices.includes(device))) return 'No such device';
  return devices.every((device) => props.feeds[device]?.online === false) ? 'Offline' : null;
});
const disabled = computed(() => props.editing || !canEdit.value || problem.value !== null);

const clearPending = () => {
  clearTimeout(timer);
  pending.value = undefined;
};
watch(state, clearPending);
onUnmounted(() => clearTimeout(timer));

async function call(args: unknown[]): Promise<boolean> {
  if (!('method' in props.card)) return false;
  busy.value = true;
  try {
    await methodService.call(props.projectId, props.card.device, props.card.method, args);
    return true;
  } catch (error) {
    $q.notify({
      type: 'negative',
      message: `${title.value}: ${error instanceof Error ? error.message : 'The call failed'}`,
    });
    return false;
  } finally {
    busy.value = false;
  }
}

async function set(next: unknown) {
  clearTimeout(timer);
  pending.value = next;
  if (await call([next])) timer = setTimeout(clearPending, PENDING_MS);
  else clearPending();
}
</script>

<style scoped lang="scss">
.panel-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 16px 20px;

  &--wide {
    grid-column: span 2;

    @media (max-width: 599px) {
      grid-column: span 1;
    }
  }

  &__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 24px;
  }

  &__title {
    min-width: 0;
    color: var(--text-muted);
    font-size: 13px;
    font-weight: 400;
    line-height: 20px;
  }

  &__switch {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .stat__value {
    margin-top: 0;
  }

  .stat__note {
    margin-top: auto;
  }
}
</style>
