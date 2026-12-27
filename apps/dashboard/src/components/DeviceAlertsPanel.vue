<template>
  <div class="device-alerts-panel">
    <header class="page-header">
      <div>
        <h1 class="page-title">Alerts</h1>
        <p class="page-subtitle">
          Get an alert when a value crosses a limit, and another when it is back to normal. The value
          is what the script sends with <code>DEVICE.emitState()</code>.
        </p>
      </div>
    </header>

    <div v-if="!delivery" class="note note--amber q-mb-md">
      <q-icon name="warning" />
      <div class="fill">
        The server has no webhook or ntfy target yet, so alerts only show here.
        <a href="https://docs.devicesdk.com/guides/alerts/" target="_blank" rel="noopener">Set one up</a>
      </div>
    </div>

    <q-form v-if="canEdit" class="card q-mb-lg" @submit="add">
      <div class="card__body form-line">
        <q-input
          v-model.trim="form.entity"
          outlined
          label="Value"
          placeholder="temperature"
          list="alert-entities"
          autocomplete="off"
          data-testid="alert-entity"
        />
        <datalist id="alert-entities">
          <option v-for="entity in entities" :key="entity" :value="entity" />
        </datalist>
        <q-select v-model="form.condition" :options="CONDITIONS" emit-value map-options outlined label="Is" />
        <q-input v-model="form.limit" outlined label="Limit" placeholder="30" data-testid="alert-limit" />
        <q-input
          v-model.number="form.minutes"
          outlined
          type="number"
          min="0"
          max="1440"
          step="any"
          label="For (minutes)"
        />
      </div>
      <div class="card__footer">
        <q-btn
          unelevated
          color="primary"
          label="Add alert"
          type="submit"
          :loading="saving"
          :disable="!canAdd"
        />
      </div>
    </q-form>

    <ErrorNote v-if="error" class="q-mb-md">{{ error }}</ErrorNote>

    <div v-if="rules.length" class="rows">
      <div v-for="rule in rules" :key="rule.id" class="row-item">
        <div class="fill">
          <div class="row-item__title">{{ describe(rule) }}</div>
          <div v-if="rule.firing" class="row-item__text">
            Since {{ formatDate(rule.fired_at ?? 0, { withTime: true }) }}
          </div>
        </div>
        <span v-if="rule.source === 'code'" class="badge">
          From code
          <q-tooltip>
            It came with the script. Change it in devicesdk.ts: the next deploy brings back what you
            delete here.
          </q-tooltip>
        </span>
        <span class="badge" :class="rule.firing ? 'badge--red' : 'badge--green'">
          {{ rule.firing ? 'Alerting' : 'Normal' }}
        </span>
        <q-btn
          v-if="canEdit"
          flat
          round
          dense
          icon="delete"
          :aria-label="`Delete alert ${describe(rule)}`"
          @click="remove(rule)"
        />
      </div>
    </div>
    <div v-else-if="!loading && !error" class="card">
      <EmptyState icon="notifications" title="No alerts yet" />
    </div>
  </div>
</template>

<script setup lang="ts">
import EmptyState from '@/components/EmptyState.vue';
import ErrorNote from '@/components/ErrorNote.vue';
import { computed, onMounted, ref } from 'vue';
import { useProjectRole } from '@/composables/useProjectRole';
import { formatDate } from '@/lib/time';
import { parseValue } from '@/lib/parseValue';
import {
  alertRuleService,
  stateService,
  type AlertCondition,
  type AlertRule,
} from '@/services/api.service';

const props = defineProps<{ projectId: string; deviceId: string }>();
const { canEdit } = useProjectRole();

const CONDITIONS: { label: string; value: AlertCondition }[] = [
  { label: 'above', value: 'above' },
  { label: 'below', value: 'below' },
  { label: 'equal to', value: 'equals' },
  { label: 'not equal to', value: 'not_equals' },
];
const emptyForm = () => ({
  entity: '',
  condition: 'above' as AlertCondition,
  limit: '',
  minutes: 0,
});

const rules = ref<AlertRule[]>([]);
const delivery = ref(true);
const entities = ref<string[]>([]);
const loading = ref(true);
const saving = ref(false);
const error = ref<string | null>(null);
const form = ref(emptyForm());

const canAdd = computed(() => {
  const { entity, condition, limit } = form.value;
  if (!entity || limit === '') return false;
  const needsNumber = condition === 'above' || condition === 'below';
  return !needsNumber || typeof parseValue(limit) === 'number';
});

const describe = (rule: AlertRule) => {
  const condition = CONDITIONS.find(({ value }) => value === rule.condition)?.label;
  const time = rule.for_seconds ? ` for ${Number((rule.for_seconds / 60).toFixed(2))} min` : '';
  const text = `${rule.entity_id} ${condition} ${rule.value}${time}`;
  return rule.name ? `${rule.name}: ${text}` : text;
};

const run = async (work: () => Promise<void>) => {
  error.value = null;
  try {
    await work();
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'Request failed';
  }
};

const load = async () => {
  const result = await alertRuleService.list(props.projectId, props.deviceId);
  rules.value = result.rules;
  delivery.value = result.delivery;
};

const add = async () => {
  if (!canAdd.value) return;
  saving.value = true;
  await run(async () => {
    const { entity, condition, limit, minutes } = form.value;
    await alertRuleService.create(props.projectId, props.deviceId, {
      entity_id: entity,
      condition,
      value: parseValue(limit),
      for_seconds: Math.round((Number(minutes) || 0) * 60),
    });
    form.value = emptyForm();
    await load();
  });
  saving.value = false;
};

const remove = (rule: AlertRule) =>
  run(async () => {
    await alertRuleService.delete(props.projectId, props.deviceId, rule.id);
    await load();
  });

onMounted(async () => {
  await run(load);
  loading.value = false;
  // Only suggestions for the form.
  const states = await stateService.getLatest(props.projectId, props.deviceId).catch(() => []);
  entities.value = states.map((state) => state.entity_id);
});
</script>

