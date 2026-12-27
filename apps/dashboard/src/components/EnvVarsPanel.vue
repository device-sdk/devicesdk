<template>
  <div class="env-vars-panel">
    <header class="page-header">
      <div>
        <h1 class="page-title">Environment Variables</h1>
        <p class="page-subtitle">
          Values are write-only: the server never returns them. Secret values are stored encrypted
          and are only decrypted inside the device runtime.
        </p>
      </div>
    </header>

    <q-form v-if="canEdit" class="card q-mb-lg" @submit="saveVar">
      <div class="card__body form-line">
        <q-input
          v-model.trim="formKey"
          outlined
          label="Key"
          placeholder="API_KEY"
          input-class="font-mono"
          autocomplete="off"
        />
        <q-input
          v-model="formValue"
          outlined
          type="password"
          label="Value"
          placeholder="New value"
          autocomplete="new-password"
        />
      </div>
      <div class="card__footer">
        <q-checkbox v-model="formSecret" label="Secret" dense />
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

    <ErrorNote v-if="error" class="q-mb-md">{{ error }}</ErrorNote>

    <q-table
      v-if="vars.length"
      :rows="vars"
      :columns="columns"
      row-key="key"
      flat
      :rows-per-page-options="[10, 25, 50]"
      :hide-pagination="vars.length <= 10"
    >
      <template #body="props">
        <q-tr :props="props">
          <q-td key="key" :props="props">
            <span class="font-mono">{{ props.row.key }}</span>
          </q-td>
          <q-td key="value" :props="props">
            <span class="font-mono text-muted" aria-label="Hidden value">{{ MASK }}</span>
          </q-td>
          <q-td key="secret" :props="props">
            <span class="badge" :class="{ 'badge--purple': props.row.secret }">
              {{ props.row.secret ? 'Secret' : 'Visible to script' }}
            </span>
          </q-td>
          <q-td key="updated_at" :props="props" class="text-muted">
            {{ relativeTime(props.row.updated_at) }}
          </q-td>
          <q-td key="actions" :props="props">
            <template v-if="canEdit">
              <q-btn flat round dense icon="edit" aria-label="Edit key" @click="editKey(props.row)" />
              <q-btn flat round dense icon="delete" aria-label="Delete key" @click="removeKey(props.row.key)" />
            </template>
          </q-td>
        </q-tr>
      </template>
    </q-table>
    <div v-else-if="loading" class="loading"><q-spinner size="24px" /></div>
    <div v-else-if="!error" class="card">
      <EmptyState icon="variables" title="No environment variables">
        Scripts read them from <code>env.VARS</code>
      </EmptyState>
    </div>
  </div>
</template>

<script setup lang="ts">
import EmptyState from '@/components/EmptyState.vue';
import ErrorNote from '@/components/ErrorNote.vue';
import { onMounted, ref } from 'vue';
import { useQuasar } from 'quasar';
import { useProjectRole } from '@/composables/useProjectRole';
import { envVarService, type EnvVarSummary } from '@/services/api.service';
import { relativeTime } from '@/lib/time';

const props = defineProps<{ projectId: string }>();
const { canEdit } = useProjectRole();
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
  { name: 'secret', label: 'Type', field: 'secret', align: 'left' as const },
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

