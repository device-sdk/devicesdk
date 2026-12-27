<template>
  <div class="project-firmware-panel">
    <header class="page-header">
      <div class="fill">
        <h1 class="page-title">Firmware</h1>
        <p class="page-subtitle">
          New firmware arrives with each server update. ESP32 boards update over the network and go
          back to the previous version if the new one can't connect. Pico boards update over USB.
        </p>
      </div>
      <div class="page-actions">
        <q-btn outline label="Refresh" :loading="loading" @click="load" />
        <q-btn
          v-if="canEdit && updatable.length > 0"
          unelevated
          color="primary"
          :label="updatable.length === 1 ? 'Update 1 device' : `Update all ${updatable.length} devices`"
          :loading="updating"
          @click="confirmUpdate(updatable)"
        />
      </div>
    </header>

    <ErrorNote v-if="error" class="q-mb-md">Couldn't load the firmware state: {{ error }}</ErrorNote>

    <q-table
      v-if="devices.length"
      :rows="devices"
      :columns="columns"
      row-key="device_id"
      flat
      :rows-per-page-options="[25, 50, 0]"
      :hide-pagination="devices.length <= 25"
    >
      <template #body="props">
        <q-tr :props="props">
          <q-td key="device_id" :props="props">
            <div class="text-weight-medium">{{ props.row.name || props.row.device_id }}</div>
            <div class="text-muted font-mono">{{ props.row.device_type || 'Unknown board' }}</div>
          </q-td>
          <q-td key="firmware_version" :props="props">{{ formatVersion(props.row.firmware_version) }}</q-td>
          <q-td key="state" :props="props">
            <div v-if="props.row.state === 'updating'" class="update-progress">
              {{ updatePhase(props.row) }}
              <q-linear-progress rounded indeterminate class="q-mt-xs" />
            </div>
            <span v-else-if="props.row.state === 'update_available'" class="badge badge--blue">
              {{ formatVersion(props.row.update.version, props.row.update.build) }} available
            </span>
            <span v-else class="text-muted">{{ stateLabels[props.row.state] }}</span>
            <div v-if="attemptProblem(props.row)" class="text-negative">
              {{ attemptProblem(props.row) }}
            </div>
          </q-td>
          <q-td key="actions" :props="props">
            <q-btn
              v-if="canEdit && props.row.state === 'update_available'"
              outline
              dense
              label="Update"
              :aria-label="`Update ${props.row.device_id}`"
              :disable="updating"
              @click="confirmUpdate([props.row])"
            />
          </q-td>
        </q-tr>
      </template>
    </q-table>
    <div v-else-if="loading" class="loading"><q-spinner size="24px" /></div>
    <div v-else-if="!error" class="card"><EmptyState icon="memory" title="No devices yet" /></div>

    <q-dialog v-model="showConfirm">
      <q-card>
        <q-card-section>
          <h2 class="dialog-title">
            Update {{ pending.length === 1 ? pending[0]?.device_id : `${pending.length} devices` }}?
          </h2>
        </q-card-section>
        <q-card-section>
          Each device downloads the new firmware and restarts. Its script stops for about a minute.
        </q-card-section>
        <q-card-actions>
          <q-btn v-close-popup flat label="Cancel" />
          <q-btn v-close-popup unelevated color="primary" label="Update" @click="update" />
        </q-card-actions>
      </q-card>
    </q-dialog>
  </div>
</template>

<script setup lang="ts">
import EmptyState from '@/components/EmptyState.vue';
import ErrorNote from '@/components/ErrorNote.vue';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useQuasar } from 'quasar';
import { useProjectRole } from '@/composables/useProjectRole';
import { firmwareService, type DeviceFirmware } from '@/services/api.service';
import { attemptProblem, formatVersion, updatePhase } from '@/lib/firmwareState';

const POLL_MS = 3000;

const props = defineProps<{ projectId: string }>();
const { canEdit } = useProjectRole();
const $q = useQuasar();

const devices = ref<DeviceFirmware[]>([]);
const loading = ref(false);
const updating = ref(false);
const error = ref<string | null>(null);
const showConfirm = ref(false);
const pending = ref<DeviceFirmware[]>([]);

const updatable = computed(() => devices.value.filter((d) => d.state === 'update_available'));

const stateLabels: Record<string, string> = {
  up_to_date: 'Up to date',
  offline: 'Offline',
  unsupported: 'Updates over USB only',
};

const columns = [
  { name: 'device_id', label: 'Device', field: 'device_id', align: 'left' as const, sortable: true },
  { name: 'firmware_version', label: 'Running', field: 'firmware_version', align: 'left' as const },
  { name: 'state', label: 'Status', field: 'state', align: 'left' as const, sortable: true },
  { name: 'actions', label: '', field: 'device_id', align: 'right' as const },
];

let controller: AbortController | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

async function load() {
  controller?.abort();
  clearTimeout(timer);
  const current = new AbortController();
  controller = current;
  loading.value = true;
  try {
    const result = await firmwareService.getProject(props.projectId, current.signal);
    if (controller !== current) return;
    devices.value = result.devices;
    error.value = null;
  } catch (e) {
    if (controller !== current) return;
    error.value = e instanceof Error ? e.message : 'Unknown error';
  } finally {
    if (controller === current) {
      loading.value = false;
      if (devices.value.some((d) => d.state === 'updating')) {
        timer = setTimeout(() => void load(), POLL_MS);
      }
    }
  }
}

function confirmUpdate(targets: DeviceFirmware[]) {
  pending.value = [...targets];
  showConfirm.value = true;
}

async function update() {
  const targets = pending.value;
  updating.value = true;
  try {
    const unapproved = targets.flatMap((d) => (d.update && !d.update.approved ? d.update.target : []));
    for (const target of new Set(unapproved)) await firmwareService.approve(target);
    const result = await firmwareService.update(
      props.projectId,
      targets.map((d) => d.device_id),
    );
    const refused = result.devices.filter((d) => !d.sent);
    if (refused.length > 0) {
      $q.notify({
        type: 'warning',
        message: refused.map((d) => `${d.device_id}: ${d.error}`).join('\n'),
        multiLine: true,
      });
    }
  } catch (e) {
    $q.notify({
      type: 'negative',
      message: e instanceof Error ? e.message : 'Failed to start the update',
    });
  } finally {
    updating.value = false;
    await load();
  }
}

watch(
  () => props.projectId,
  () => {
    devices.value = [];
    void load();
  },
);
onMounted(() => void load());
onUnmounted(() => {
  const current = controller;
  controller = null;
  current?.abort();
  clearTimeout(timer);
});
</script>


<style scoped>
.update-progress {
  min-width: 180px;
}
</style>
