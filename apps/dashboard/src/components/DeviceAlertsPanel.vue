<template>
  <div class="device-alerts-panel">
    <p class="text-body2 text-grey-7 q-mb-md">
      Get an alert when a value crosses a limit, and another when it is back to normal. The value is
      what the script sends with <span class="font-mono">DEVICE.emitState()</span>.
    </p>

    <q-banner v-if="!delivery" dense rounded class="bg-orange-1 text-orange-10 q-mb-md">
      The server has no webhook or ntfy target yet, so alerts only show here.
      <a href="https://docs.devicesdk.com/guides/alerts/" target="_blank" rel="noopener">Set one up</a>
    </q-banner>

    <q-form class="row q-col-gutter-sm items-center q-mb-lg" @submit="add">
      <div class="col-12 col-sm-3">
        <q-input
          v-model.trim="form.entity"
          outlined
          dense
          label="Value"
          placeholder="temperature"
          list="alert-entities"
          autocomplete="off"
          data-testid="alert-entity"
        />
        <datalist id="alert-entities">
          <option v-for="entity in entities" :key="entity" :value="entity" />
        </datalist>
      </div>
      <div class="col-6 col-sm-2">
        <q-select
          v-model="form.condition"
          :options="CONDITIONS"
          emit-value
          map-options
          outlined
          dense
          label="Is"
        />
      </div>
      <div class="col-6 col-sm-2">
        <q-input v-model="form.limit" outlined dense label="Limit" data-testid="alert-limit" />
      </div>
      <div class="col-6 col-sm-2">
        <q-input
          v-model.number="form.minutes"
          outlined
          dense
          type="number"
          min="0"
          max="1440"
          step="any"
          label="For (minutes)"
        />
      </div>
      <div class="col-auto">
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

    <q-banner v-if="error" dense rounded class="bg-red-1 text-negative q-mb-md">
      {{ error }}
    </q-banner>

    <q-list v-if="rules.length" separator bordered class="rounded-borders">
      <q-item v-for="rule in rules" :key="rule.id">
        <q-item-section>
          <q-item-label>{{ describe(rule) }}</q-item-label>
          <q-item-label caption>
            {{ rule.firing ? `Since ${formatDate(rule.fired_at ?? 0, { withTime: true })}` : 'Normal' }}
          </q-item-label>
        </q-item-section>
        <q-item-section v-if="rule.firing" side>
          <q-badge color="negative" label="Alerting" />
        </q-item-section>
        <q-item-section side>
          <q-btn
            flat
            round
            dense
            icon="delete"
            :aria-label="`Delete alert ${describe(rule)}`"
            @click="remove(rule)"
          />
        </q-item-section>
      </q-item>
    </q-list>
    <div v-else-if="!loading && !error" class="text-center q-pa-lg text-grey-6">No alerts yet.</div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { formatDate } from '@/lib/time';
import { parseValue } from '@/lib/parseValue';
import {
  alertRuleService,
  stateService,
  type AlertCondition,
  type AlertRule,
} from '@/services/api.service';

const props = defineProps<{ projectId: string; deviceId: string }>();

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
