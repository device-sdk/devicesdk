<template>
  <div class="device-kv-panel">
    <q-banner dense rounded class="bg-orange-1 text-orange-10 q-mb-md">
      <template #avatar>
        <q-icon name="warning" color="orange-9" />
      </template>
      What the script keeps with <span class="font-mono">DEVICE.kv</span>. It can contain
      sensitive values - treat this data as untrusted. Values larger than
      {{ maxValueBytes }} bytes are truncated here and cannot be edited.
    </q-banner>

    <q-form class="row q-col-gutter-sm items-center q-mb-md" @submit="applyPrefix">
      <div class="col-12 col-sm-6">
        <q-input
          v-model="prefixInput"
          outlined
          dense
          label="Filter by key prefix"
          placeholder="e.g. counters:"
          autocomplete="off"
        />
      </div>
      <div class="col-auto">
        <q-btn unelevated color="primary" label="Filter" type="submit" icon="search" />
      </div>
      <div class="col-auto">
        <q-btn flat color="grey-7" label="Clear" :disable="!activePrefix" @click="clearPrefix" />
      </div>
      <div class="col-auto">
        <q-btn
          flat
          color="primary"
          label="Refresh"
          icon="refresh"
          :loading="loading"
          @click="loadFirst"
        />
      </div>
      <q-space />
      <div class="col-auto">
        <q-btn outline color="primary" label="Add key" icon="add" @click="openEditor()" />
      </div>
    </q-form>

    <q-banner v-if="error" dense rounded class="bg-red-1 text-negative q-mb-md">
      Couldn't load KV entries: {{ error }}
      <template #action>
        <q-btn flat color="negative" label="Retry" icon="refresh" @click="loadFirst" />
      </template>
    </q-banner>

    <q-table
      :rows="entries"
      :columns="columns"
      row-key="key"
      flat
      :loading="loading"
      :rows-per-page-options="[0]"
      hide-pagination
    >
      <template #body="props">
        <q-tr :props="props">
          <q-td key="key" :props="props">
            <span class="font-mono">{{ props.row.key }}</span>
            <q-chip
              v-if="props.row.truncated"
              color="orange-2"
              text-color="orange-10"
              size="xs"
              icon="content_cut"
              class="q-ml-sm"
            >
              Truncated ({{ props.row.value_bytes }} bytes)
            </q-chip>
          </q-td>
          <q-td key="value" :props="props">
            <span class="font-mono kv-preview">{{ kvPreview(formatKvValue(props.row.value)) }}</span>
          </q-td>
          <q-td key="updated_at" :props="props">
            {{ formatDate(props.row.updated_at, { withTime: true }) }}
          </q-td>
          <q-td key="actions" :props="props">
            <q-btn
              flat
              dense
              icon="visibility"
              :aria-label="`View KV value for ${props.row.key}`"
              @click="openValue(props.row)"
            />
            <q-btn
              flat
              dense
              icon="edit"
              :disable="props.row.truncated"
              :aria-label="`Edit KV value of ${props.row.key}`"
              @click="openEditor(props.row)"
            />
            <q-btn
              flat
              dense
              icon="delete"
              :aria-label="`Delete KV key ${props.row.key}`"
              @click="confirmDelete(props.row.key)"
            />
          </q-td>
        </q-tr>
      </template>

      <template #no-data>
        <div v-if="!loading && !error" class="full-width text-center q-pa-xl">
          <q-icon name="storage" size="64px" color="grey-4" class="q-mb-md" />
          <div class="text-h6 text-grey-6 q-mb-sm">
            {{ activePrefix ? 'No keys match this prefix' : 'No stored keys yet' }}
          </div>
          <p class="text-body2 text-grey-5">
            Call <span class="font-mono">DEVICE.kv.put()</span> from your script to persist values.
          </p>
        </div>
      </template>
    </q-table>

    <div v-if="nextCursor" class="row justify-center q-mt-md">
      <q-btn
        outline
        color="primary"
        label="Load more"
        icon="expand_more"
        :loading="loadingMore"
        @click="loadMore"
      />
    </div>

    <q-dialog v-model="showEditor">
      <q-card style="min-width: min(560px, 90vw)">
        <q-form data-testid="kv-editor" @submit="save">
          <q-card-section class="text-h6">{{ editing.isNew ? 'Add key' : 'Edit value' }}</q-card-section>
          <q-card-section class="q-gutter-md">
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
          <q-card-actions align="right">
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
      <q-card style="min-width: min(680px, 90vw)">
        <q-card-section class="row items-center">
          <div class="text-h6 font-mono">{{ viewing?.key }}</div>
          <q-space />
          <q-btn icon="close" flat round dense aria-label="Close" v-close-popup />
        </q-card-section>
        <q-separator />
        <q-card-section>
          <div class="text-caption text-grey-7 q-mb-sm">
            Updated {{ viewing ? formatDate(viewing.updated_at, { withTime: true }) : '' }}
            <template v-if="viewing?.truncated">
              - server returned a truncated value ({{ viewing.value_bytes }} bytes stored)
            </template>
          </div>
          <pre class="kv-full font-mono">{{ viewing ? formatKvValue(viewing.value) : '' }}</pre>
        </q-card-section>
      </q-card>
    </q-dialog>
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue';
import { useQuasar } from 'quasar';
import { kvService, type KvEntry } from '@/services/api.service';
import { formatDate } from '@/lib/time';
import { formatKvValue, kvPreview } from '@/lib/formatKvValue';

const props = defineProps<{ projectId: string; deviceId: string }>();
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
  max-width: 32rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
}

.kv-full {
  margin: 0;
  max-height: 60vh;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  background: hsl(240, 10%, 10%);
  color: hsl(0, 0%, 90%);
  padding: 1rem;
  border-radius: 6px;
}
</style>
