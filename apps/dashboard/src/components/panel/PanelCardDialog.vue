<template>
  <q-dialog :model-value="modelValue" @update:model-value="$emit('update:modelValue', $event)">
    <q-card>
      <DialogHead :title="card ? 'Edit Card' : 'Add Card'" />
      <q-form @submit="save">
        <q-card-section class="stack">
          <q-select v-model="form.type" :options="TYPES" emit-value map-options outlined label="Card" />

          <div v-for="(row, i) in rows" :key="i" class="form-line">
            <q-select
              v-model="row.device"
              :options="devices"
              outlined
              label="Device"
              data-testid="card-device"
              @update:model-value="row.entity = ''"
            />
            <q-input
              v-if="form.type !== 'button'"
              v-model.trim="row.entity"
              outlined
              label="Value"
              placeholder="temperature"
              autocomplete="off"
              :list="`panel-entities-${i}`"
              data-testid="card-entity"
            />
            <datalist :id="`panel-entities-${i}`">
              <option v-for="entity in entities[row.device] ?? []" :key="entity" :value="entity" />
            </datalist>
            <q-btn
              v-if="rows.length > 1"
              flat
              round
              dense
              icon="close"
              :aria-label="`Remove line ${i + 1}`"
              @click="form.series.splice(i, 1)"
            />
          </div>
          <q-btn
            v-if="form.type === 'chart' && rows.length < MAX_LINES"
            outline
            icon="add"
            label="Add line"
            class="self-start"
            @click="form.series.push({ device: rows[0]?.device ?? '', entity: '' })"
          />

          <template v-if="isControl">
            <q-input
              v-model.trim="form.method"
              outlined
              label="Method"
              :hint="METHOD_HINTS[form.type]"
              autocomplete="off"
              list="panel-methods"
              data-testid="card-method"
            />
            <datalist id="panel-methods">
              <option v-for="method in methods[rows[0]?.device ?? ''] ?? []" :key="method" :value="method" />
            </datalist>
          </template>
          <q-input
            v-if="form.type === 'button'"
            v-model="form.args"
            outlined
            label="Arguments (optional)"
            placeholder='0.5, "on"'
            input-class="font-mono"
          />
          <div v-if="form.type === 'slider'" class="form-line">
            <q-input v-model.number="form.min" outlined type="number" step="any" label="From" />
            <q-input v-model.number="form.max" outlined type="number" step="any" label="To" />
            <q-input v-model.number="form.step" outlined type="number" step="any" min="0" label="Step" />
          </div>
          <q-select
            v-if="form.type === 'chart'"
            v-model="form.hours"
            :options="HOURS"
            emit-value
            map-options
            outlined
            label="Time"
          />

          <div class="form-line">
            <q-input v-model.trim="form.title" outlined label="Title (optional)" maxlength="100" />
            <q-input
              v-if="form.type === 'value' || form.type === 'chart' || form.type === 'slider'"
              v-model.trim="form.unit"
              outlined
              label="Unit (optional)"
              placeholder="°C"
              maxlength="16"
            />
          </div>
        </q-card-section>
        <q-card-actions>
          <q-btn v-close-popup flat label="Cancel" />
          <q-btn
            unelevated
            color="primary"
            :label="card ? 'Save' : 'Add'"
            type="submit"
            :disable="!result"
          />
        </q-card-actions>
      </q-form>
    </q-card>
  </q-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import DialogHead from '@/components/DialogHead.vue';
import { cardSeries } from '@/lib/panelCards';
import { parseArguments } from '@/lib/parseValue';
import { methodService, stateService, type PanelCard } from '@/services/api.service';

const props = defineProps<{
  modelValue: boolean;
  projectId: string;
  devices: string[];
  /** The card to change; without it, the dialog makes a new one. */
  card?: PanelCard | undefined;
}>();
const emit = defineEmits<{ 'update:modelValue': [open: boolean]; save: [card: PanelCard] }>();

const MAX_LINES = 6;
const TYPES = [
  { label: 'Value', value: 'value' },
  { label: 'Chart', value: 'chart' },
  { label: 'Button', value: 'button' },
  { label: 'Switch', value: 'switch' },
  { label: 'Slider', value: 'slider' },
];
const HOURS = [
  { label: 'Last hour', value: 1 },
  { label: 'Last day', value: 24 },
  { label: 'Last week', value: 168 },
];
const METHOD_HINTS: Record<string, string> = {
  button: 'A public method of the script',
  switch: 'Called with true or false',
  slider: 'Called with the number',
};

const emptyForm = () => ({
  type: 'value' as PanelCard['type'],
  title: '',
  unit: '',
  series: [{ device: props.devices.length === 1 ? (props.devices[0] ?? '') : '', entity: '' }],
  hours: 24 as 1 | 24 | 168,
  method: '',
  args: '',
  min: 0,
  max: 100,
  step: 1,
});
const form = ref(emptyForm());

const isControl = computed(() => !['value', 'chart'].includes(form.value.type));
const rows = computed(() => (form.value.type === 'chart' ? form.value.series : form.value.series.slice(0, 1)));

/** The card of the form, or null while something is missing. */
const result = computed<PanelCard | null>(() => {
  const { type, method, hours, min, max, step } = form.value;
  const [first] = rows.value;
  if (!first?.device) return null;
  if (type !== 'button' && rows.value.some((row) => !row.device || !row.entity)) return null;
  if (isControl.value && !method) return null;
  const { device, entity } = first;
  const base = form.value.title ? { title: form.value.title } : {};
  const unit = form.value.unit ? { unit: form.value.unit } : {};
  switch (type) {
    case 'value':
      return { type, ...base, ...unit, device, entity };
    case 'chart':
      return { type, ...base, ...unit, series: rows.value.map((row) => ({ ...row })), hours };
    case 'button':
      return { type, ...base, device, method, args: form.value.args.trim() ? parseArguments(form.value.args) : [] };
    case 'switch':
      return { type, ...base, device, entity, method };
    default:
      if (![min, max, step].every(Number.isFinite) || min >= max || step <= 0) return null;
      return { type: 'slider', ...base, ...unit, device, entity, method, min, max, step };
  }
});

const save = () => {
  if (!result.value) return;
  emit('save', result.value);
  emit('update:modelValue', false);
};

// Suggestions of each device, loaded when it is chosen.
const entities = ref<Record<string, string[]>>({});
const methods = ref<Record<string, string[]>>({});
watch(
  () => (props.modelValue ? rows.value.map((row) => row.device).filter(Boolean) : []),
  (chosen) => {
    for (const device of chosen) {
      if (entities.value[device]) continue;
      entities.value[device] = [];
      void stateService
        .getLatest(props.projectId, device)
        .then((states) => (entities.value[device] = states.map((s) => s.entity_id)))
        .catch(() => undefined);
      void methodService
        .list(props.projectId, device)
        .then((list) => (methods.value[device] = list.methods.map((m) => m.name)))
        .catch(() => undefined);
    }
  },
);

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return;
    entities.value = {};
    const { card } = props;
    form.value = emptyForm();
    if (!card) return;
    Object.assign(form.value, card, {
      series: card.type === 'button' ? [{ device: card.device, entity: '' }] : cardSeries(card).map((s) => ({ ...s })),
      args: card.type === 'button' ? JSON.stringify(card.args).slice(1, -1) : '',
    });
  },
  { immediate: true },
);
</script>
