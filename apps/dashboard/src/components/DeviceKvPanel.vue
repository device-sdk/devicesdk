<template>
  <div class="device-kv-panel">
    <header class="page-header">
      <div>
        <h1 class="page-title">Storage</h1>
        <p class="page-subtitle">
          What the script keeps with <code>DEVICE.kv</code>. It can contain sensitive values. Values
          larger than {{ maxValueBytes }} bytes are cut here and cannot be edited.
        </p>
      </div>
      <q-btn v-if="canEdit" unelevated color="primary" label="Add key" icon="add" @click="openEditor()" />
    </header>

    <q-form class="toolbar" @submit="applyPrefix">
      <q-input
        v-model="prefixInput"
        outlined
        class="fill"
        placeholder="Filter by key prefix, e.g. counters:"
        aria-label="Filter by key prefix"
        autocomplete="off"
      >
        <template #prepend><q-icon name="search" /></template>
      </q-input>
      <q-btn outline label="Filter" type="submit" style="min-height: 40px" />
      <q-btn v-if="activePrefix" flat label="Clear" @click="clearPrefix" />
      <q-btn flat round icon="refresh" aria-label="Refresh" :loading="loading" @click="loadFirst" />
    </q-form>

    <ErrorNote v-if="error" class="q-mb-md" :retry="loadFirst">
      Couldn't load KV entries: {{ error }}
    </ErrorNote>

    <q-table
      v-if="entries.length"
      :rows="entries"
      :columns="columns"
      row-key="key"
      flat
      :rows-per-page-options="[0]"
      hide-pagination
    >
      <template #body="props">
        <q-tr :props="props">
          <q-td key="key" :props="props">
            <span class="font-mono">{{ props.row.key }}</span>
            <span v-if="props.row.truncated" class="badge badge--amber q-ml-sm">
              Truncated ({{ props.row.value_bytes }} bytes)
            </span>
          </q-td>
          <q-td key="value" :props="props">
            <span class="font-mono text-muted kv-preview">{{ kvPreview(formatKvValue(props.row.value)) }}</span>
          </q-td>
          <q-td key="updated_at" :props="props" class="text-muted">
            {{ relativeTime(props.row.updated_at) }}
          </q-td>
          <q-td key="actions" :props="props">
            <q-btn
              flat
              round
              dense
              icon="visibility"
              :aria-label="`View KV value for ${props.row.key}`"
              @click="openValue(props.row)"
            />
            <q-btn
              v-if="canEdit"
              flat
              round
              dense
              icon="edit"
              :disable="props.row.truncated"
              :aria-label="`Edit KV value of ${props.row.key}`"
              @click="openEditor(props.row)"
            />
            <q-btn
              v-if="canEdit"
              flat
              round
              dense
              icon="delete"
              :aria-label="`Delete KV key ${props.row.key}`"
              @click="confirmDelete(props.row.key)"
            />
          </q-td>
        </q-tr>
      </template>
    </q-table>
    <div v-else-if="loading" class="loading"><q-spinner size="24px" /></div>
    <div v-else-if="!error" class="card">
      <EmptyState icon="storage" :title="activePrefix ? 'No keys match this prefix' : 'No stored keys yet'">
        Call <code>DEVICE.kv.put()</code> from your script to persist values.
      </EmptyState>
    </div>

    <div v-if="nextCursor" class="row justify-center q-mt-md">
      <q-btn outline label="Load more" :loading="loadingMore" @click="loadMore" />
    </div>

    <q-dialog v-model="showEditor">
      <q-card>
        <q-form data-testid="kv-editor" @submit="save">
          <q-card-section>
            <h2 class="dialog-title">{{ editing.isNew ? 'Add key' : 'Edit value' }}</h2>
          </q-card-section>
          <q-card-section class="stack">
            <q-input
              v-model="editing.key"
              outlined
              label="Key"
              maxlength="128"
              :readonly="!editing.isNew"
              autocomplete="off"
            />
            <q-input
              v-model="editing.value"
              outlined
              autogrow
              type="textarea"
              label="Value (JSON)"
              hint="Text needs quotes: &quot;on&quot;"
              input-class="font-mono"
            />
            <div v-if="editError" class="text-negative">{{ editError }}</div>
          </q-card-section>
          <q-card-actions>
            <q-btn v-close-popup flat label="Cancel" />
            <q-btn
              unelevated
              color="primary"
              label="Save"
              type="submit"
              :loading="saving"
              :disable="!editing.key"
            />
          </q-card-actions>
        </q-form>
      </q-card>
    </q-dialog>

    <q-dialog v-model="showValueDialog">
      <q-card class="kv-card">
        <q-card-section class="dialog-head">
          <div class="fill">
            <h2 class="dialog-title font-mono break-all">{{ viewing?.key }}</h2>
            <p class="section-text">
              Updated {{ viewing ? formatDate(viewing.updated_at, { withTime: true }) : '' }}
              <template v-if="viewing?.truncated">
                - server returned a truncated value ({{ viewing.value_bytes }} bytes stored)
              </template>
            </p>
          </div>
          <q-btn v-close-popup icon="close" flat round dense aria-label="Close" />
        </q-card-section>
        <q-card-section>
          <pre class="code-box">{{ viewing ? formatKvValue(viewing.value) : '' }}</pre>
        </q-card-section>
      </q-card>
    </q-dialog>
  </div>
</template>

<script setup lang="ts">
import EmptyState from '@/components/EmptyState.vue';
import ErrorNote from '@/components/ErrorNote.vue';
import { onMounted, onUnmounted, ref, watch } from 'vue';
import { useQuasar } from 'quasar';
import { useProjectRole } from '@/composables/useProjectRole';
import { kvService, type KvEntry } from '@/services/api.service';
import { formatDate, relativeTime } from '@/lib/time';
import { formatKvValue, kvPreview } from '@/lib/formatKvValue';

const props = defineProps<{ projectId: string; deviceId: string }>();
const { canEdit } = useProjectRole();
const $q = useQuasar();

const entries = ref<KvEntry[]>([]);
const loading = ref(false);
const loadingMore = ref(false);
const error = ref<string | null>(null);
const prefixInput = ref('');
const activePrefix = ref('');
const nextCursor = ref<string | null>(null);
const maxValueBytes = ref(4096);
const viewing = ref<KvEntry | null>(null);
const showValueDialog = ref(false);
const showEditor = ref(false);
const editing = ref({ key: '', value: '', isNew: true });
const editError = ref<string | null>(null);
const saving = ref(false);

const columns = [
  { name: 'key', label: 'Key', field: 'key', align: 'left' as const },
  { name: 'value', label: 'Value', field: 'value', align: 'left' as const },
  { name: 'updated_at', label: 'Updated', field: 'updated_at', align: 'left' as const },
  { name: 'actions', label: '', field: 'actions', align: 'right' as const },
];

let fetchController: AbortController | null = null;

const fetchPage = async (cursor?: string, append = false) => {
  fetchController?.abort();
  const controller = new AbortController();
  fetchController = controller;
  if (append) loadingMore.value = true;
  else loading.value = true;
  try {
    error.value = null;
    const result = await kvService.list(
      props.projectId,
      props.deviceId,
      { prefix: activePrefix.value || undefined, cursor, limit: 50 },
      controller.signal,
    );
    if (controller.signal.aborted) return;
    entries.value = append ? [...entries.value, ...result.entries] : result.entries;
    nextCursor.value = result.next_cursor;
    maxValueBytes.value = result.max_value_bytes;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return;
    error.value = err instanceof Error ? err.message : 'Request failed';
  } finally {
    if (fetchController === controller) {
      loading.value = false;
      loadingMore.value = false;
      fetchController = null;
    }
  }
};

const loadFirst = () => fetchPage();
const loadMore = () => {
  if (nextCursor.value) return fetchPage(nextCursor.value, true);
  return Promise.resolve();
};
const applyPrefix = () => {
  activePrefix.value = prefixInput.value.trim();
  return loadFirst();
};
const clearPrefix = () => {
  prefixInput.value = '';
  activePrefix.value = '';
  return loadFirst();
};
const openValue = (entry: KvEntry) => {
  viewing.value = entry;
  showValueDialog.value = true;
};

const openEditor = (entry?: KvEntry) => {
  editing.value = entry
    ? { key: entry.key, value: formatKvValue(entry.value), isNew: false }
    : { key: '', value: '', isNew: true };
  editError.value = null;
  showEditor.value = true;
};
const save = async () => {
  const { key, value } = editing.value;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    editError.value = 'This is not valid JSON. Put text in quotes.';
    return;
  }
  saving.value = true;
  try {
    await kvService.set(props.projectId, props.deviceId, key, parsed);
    showEditor.value = false;
    await loadFirst();
  } catch (err) {
    editError.value = err instanceof Error ? err.message : 'Request failed';
  } finally {
    saving.value = false;
  }
};
const remove = async (key: string) => {
  try {
    await kvService.delete(props.projectId, props.deviceId, key);
    await loadFirst();
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'Request failed';
  }
};
const confirmDelete = (key: string) => {
  $q.dialog({
    title: 'Delete key?',
    message: `The script loses the value of ${key}.`,
    cancel: true,
    ok: { label: 'Delete', color: 'negative', unelevated: true },
  }).onOk(() => void remove(key));
};

watch(
  () => [props.projectId, props.deviceId],
  () => {
    entries.value = [];
    nextCursor.value = null;
    viewing.value = null;
    showValueDialog.value = false;
    prefixInput.value = '';
    activePrefix.value = '';
    void loadFirst();
  },
);

onMounted(() => {
  void loadFirst();
});
onUnmounted(() => {
  fetchController?.abort();
});
</script>


<style scoped lang="scss">
.kv-preview {
  display: inline-block;
  max-width: 24rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
}

.kv-card {
  width: 680px !important;
}
</style>
