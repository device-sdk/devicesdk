<template>
  <div class="project-firmware-panel">
    <div class="row items-center justify-between q-mb-md">
      <div class="text-subtitle1 text-weight-bold">Firmware</div>
      <div class="row q-gutter-sm">
        <q-btn flat color="primary" label="Refresh" icon="refresh" :loading="loading" @click="load" />
        <q-btn
          v-if="updatable.length > 0"
          unelevated
          color="primary"
          icon="system_update_alt"
          :label="updatable.length === 1 ? 'Update 1 device' : `Update all ${updatable.length} devices`"
          :loading="updating"
          @click="confirmUpdate(updatable)"
        />
      </div>
    </div>

    <q-banner v-if="error" dense rounded class="bg-red-1 text-negative q-mb-md">
      Couldn't load the firmware state: {{ error }}
    </q-banner>

    <q-table
      :rows="devices"
      :columns="columns"
      row-key="device_id"
      flat
      :loading="loading && devices.length === 0"
      :rows-per-page-options="[25, 50, 0]"
    >
      <template #body="props">
        <q-tr :props="props">
          <q-td key="device_id" :props="props">
            <div class="text-weight-medium">{{ props.row.name || props.row.device_id }}</div>
            <div class="text-caption text-grey-6 font-mono">{{ props.row.device_type || 'Unknown board' }}</div>
          </q-td>
          <q-td key="firmware_version" :props="props">{{ formatVersion(props.row.firmware_version) }}</q-td>
          <q-td key="state" :props="props">
            <div v-if="props.row.state === 'updating'" class="update-progress">
              {{ updatePhase(props.row) }}
              <q-linear-progress rounded indeterminate class="q-mt-xs" />
            </div>
            <span v-else-if="props.row.state === 'update_available'">
              {{ formatVersion(props.row.update.version, props.row.update.build) }} available
            </span>
            <span v-else class="text-grey-7">{{ stateLabels[props.row.state] }}</span>
            <div v-if="attemptProblem(props.row)" class="text-caption text-negative">
              {{ attemptProblem(props.row) }}
            </div>
          </q-td>
          <q-td key="actions" :props="props">
            <q-btn
              v-if="props.row.state === 'update_available'"
              outline
              dense
              no-caps
              color="primary"
              class="q-px-sm"
              label="Update"
              :aria-label="`Update ${props.row.device_id}`"
              :disable="updating"
              @click="confirmUpdate([props.row])"
            />
          </q-td>
        </q-tr>
      </template>
      <template #no-data>
        <div v-if="!loading && !error" class="full-width text-center text-grey-6 q-pa-xl">No devices yet</div>
      </template>
    </q-table>

    <p class="text-caption text-grey-7 q-mt-md">
      New firmware arrives with each server update. ESP32 boards with 8 MB of flash update over the network and go back
      to the previous version if the new one can't connect. Other boards update over USB.
    </p>

    <q-dialog v-model="showConfirm">
      <q-card style="min-width: min(440px, 90vw)">
        <q-card-section class="text-h6">
          Update {{ pending.length === 1 ? pending[0]?.device_id : `${pending.length} devices` }}?
        </q-card-section>
        <q-card-section class="q-pt-none">
          Each device downloads the new firmware and restarts. Its script stops for about a minute.
        </q-card-section>
        <q-card-actions align="right">
          <q-btn v-close-popup flat label="Cancel" />
          <q-btn v-close-popup unelevated color="primary" label="Update" @click="update" />
        </q-card-actions>
      </q-card>
    </q-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useQuasar } from 'quasar';
import { firmwareService, type DeviceFirmware } from '@/services/api.service';
import { attemptProblem, formatVersion, updatePhase } from '@/lib/firmwareState';

const POLL_MS = 3000;

const props = defineProps<{ projectId: string }>();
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
    const unapproved = targets.filter((d) => d.update && !d.update.approved && d.device_type);
    for (const type of new Set(unapproved.map((d) => d.device_type))) {
      await firmwareService.approve(`${type}-8mb`);
    }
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
        position: 'top',
      });
    }
  } catch (e) {
    $q.notify({
      type: 'negative',
      message: e instanceof Error ? e.message : 'Failed to start the update',
      position: 'top',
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
