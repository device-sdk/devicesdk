<template>
  <div class="env-vars-panel">
    <div class="text-subtitle1 text-weight-bold q-mb-sm">Environment Variables</div>
    <p class="text-body2 text-grey-7 q-mb-md">
      Values are write-only: the server never returns them. Secret values are stored
      encrypted and are only decrypted inside the device runtime.
    </p>

    <q-form class="row q-col-gutter-sm items-end q-mb-lg" @submit="saveVar">
      <div class="col-12 col-sm-4">
        <q-input
          v-model.trim="formKey"
          outlined
          dense
          label="Key"
          placeholder="API_KEY"
          autocomplete="off"
        />
      </div>
      <div class="col-12 col-sm-4">
        <q-input
          v-model="formValue"
          outlined
          dense
          type="password"
          label="Value (write-only)"
          placeholder="New value"
          autocomplete="new-password"
        />
      </div>
      <div class="col-auto">
        <q-checkbox v-model="formSecret" label="Secret" dense />
      </div>
      <div class="col-auto">
        <q-btn
          unelevated
          color="primary"
          label="Save Variable"
          type="submit"
          :loading="saving"
          :disable="!formKey || !formValue"
        />
      </div>
    </q-form>

    <q-banner v-if="error" dense rounded class="bg-red-1 text-negative q-mb-md">
      {{ error }}
    </q-banner>

    <q-table
      :rows="vars"
      :columns="columns"
      row-key="key"
      :loading="loading"
      flat
      dense
      :rows-per-page-options="[10, 25, 50]"
    >
      <template #body="props">
        <q-tr :props="props">
          <q-td key="key" :props="props">
            <span class="font-mono">{{ props.row.key }}</span>
          </q-td>
          <q-td key="value" :props="props">
            <span class="font-mono" aria-label="Hidden value">{{ MASK }}</span>
          </q-td>
          <q-td key="secret" :props="props">
            <q-chip
              :color="props.row.secret ? 'deep-purple-1' : 'grey-3'"
              :text-color="props.row.secret ? 'deep-purple-9' : 'grey-8'"
              :icon="props.row.secret ? 'lock' : 'lock_open'"
              size="sm"
            >
              {{ props.row.secret ? 'Secret' : 'Visible to script' }}
            </q-chip>
          </q-td>
          <q-td key="updated_at" :props="props">
            {{ formatDate(props.row.updated_at, { withTime: true }) }}
          </q-td>
          <q-td key="actions" :props="props">
            <q-btn flat round dense icon="edit" aria-label="Edit key" @click="editKey(props.row)" />
            <q-btn
              flat
              round
              dense
              color="negative"
              icon="delete"
              aria-label="Delete key"
              @click="removeKey(props.row.key)"
            />
          </q-td>
        </q-tr>
      </template>

      <template #no-data>
        <div class="full-width text-center q-pa-lg text-grey-6">
          No environment variables set for this project.
        </div>
      </template>
    </q-table>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useQuasar } from 'quasar';
import { envVarService, type EnvVarSummary } from '@/services/api.service';
import { formatDate } from '@/lib/time';

const props = defineProps<{ projectId: string }>();
const $q = useQuasar();

const MASK = '••••••••';
const vars = ref<EnvVarSummary[]>([]);
const loading = ref(false);
const saving = ref(false);
const error = ref<string | null>(null);
const formKey = ref('');
const formValue = ref('');
const formSecret = ref(false);

const columns = [
  { name: 'key', label: 'Key', field: 'key', align: 'left' as const },
  { name: 'value', label: 'Value', field: 'value', align: 'left' as const },
  { name: 'secret', label: 'Secret', field: 'secret', align: 'left' as const },
  { name: 'updated_at', label: 'Updated', field: 'updated_at', align: 'left' as const },
  { name: 'actions', label: '', field: 'actions', align: 'right' as const },
];

const load = async () => {
  try {
    loading.value = true;
    error.value = null;
    vars.value = await envVarService.list(props.projectId);
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'Failed to load environment variables';
  } finally {
    loading.value = false;
  }
};

const editKey = (row: EnvVarSummary) => {
  formKey.value = row.key;
  formValue.value = '';
  formSecret.value = Boolean(row.secret);
};

const saveVar = async () => {
  const key = formKey.value.trim();
  if (!key || !formValue.value) return;
  try {
    saving.value = true;
    error.value = null;
    await envVarService.set(
      props.projectId,
      { [key]: formValue.value },
      { [key]: formSecret.value },
    );
    formKey.value = '';
    formValue.value = '';
    formSecret.value = false;
    await load();
    $q.notify({ type: 'positive', message: `Saved ${key}.` });
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'Failed to save environment variable';
  } finally {
    saving.value = false;
  }
};

const removeKey = async (key: string) => {
  try {
    error.value = null;
    await envVarService.delete(props.projectId, key);
    await load();
    $q.notify({ type: 'positive', message: `Deleted ${key}.` });
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'Failed to delete environment variable';
  }
};

onMounted(load);
</script>
