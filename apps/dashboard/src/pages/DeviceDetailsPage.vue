<template>
  <q-page class="page" :class="{ 'page--narrow': activeTab === 'settings' }">
    <div v-if="loading" class="loading"><q-spinner size="24px" /> Loading device...</div>

    <div v-else-if="loadError" class="card">
      <EmptyState icon="error" title="Couldn't load this device">
        {{ loadError }}
        <template #actions>
          <q-btn outline label="Back to project" :to="`/projects/${projectId}`" />
          <q-btn unelevated color="primary" label="Retry" @click="fetchDevice" />
        </template>
      </EmptyState>
    </div>

    <template v-else-if="device">
      <div v-if="rollback" class="note note--amber q-mb-lg">
        <q-icon name="undo" />
        <div class="fill">
          Version {{ rollback.from_version_id.slice(0, 8) }} failed right after its deploy, so this
          device is back on version {{ rollback.to_version_id.slice(0, 8) }}.
          <div class="font-mono">{{ rollback.reason }}</div>
        </div>
      </div>

      <template v-if="activeTab === 'overview'">
        <header class="page-header">
          <div>
            <h1 class="page-title">{{ device.name || device.device_id }}</h1>
            <p class="page-subtitle">{{ device.description || device.device_id }}</p>
          </div>
          <div v-if="canEdit" class="page-actions">
            <q-btn outline label="Edit Device" @click="showEditDialog = true" />
            <q-btn outline label="Change Wi-Fi" @click="showWifiDialog = true" />
            <q-btn outline label="Flash Firmware" @click="showFlashDialog = true" />
            <q-btn unelevated color="primary" label="Upload Script" :to="`${devicePath}/script`" />
          </div>
        </header>

        <div class="columns">
          <section class="card card__body">
            <h2 class="card__title q-mb-md">Device Information</h2>
            <dl class="facts">
              <div>
                <dt>Status</dt>
                <dd><StatusBadge v-bind="status" /></dd>
              </div>
              <div>
                <dt>Last Connected</dt>
                <dd>
                  <template v-if="device.last_connected_at">
                    {{ relativeTime(device.last_connected_at) }}
                    <q-tooltip>{{ formatDate(device.last_connected_at, { withTime: true }) }}</q-tooltip>
                  </template>
                  <template v-else>Never</template>
                </dd>
              </div>
              <div>
                <dt>Firmware</dt>
                <dd>{{ firmwareLabel }}</dd>
              </div>
              <div>
                <dt>Slug</dt>
                <dd class="font-mono">{{ device.device_id }}</dd>
              </div>
              <div>
                <dt>Created</dt>
                <dd>{{ formatDate(device.created_at, { withTime: true }) }}</dd>
              </div>
            </dl>
          </section>

          <section class="card">
            <div class="card__body">
              <h2 class="card__title">Current Script</h2>
              <EmptyState v-if="!device.current_version_id" icon="code" title="No script deployed">
                Upload a script so that the device has something to run
              </EmptyState>
              <dl v-else class="facts q-mt-md">
                <div>
                  <dt>Version</dt>
                  <dd class="font-mono">{{ device.current_version_id }}</dd>
                </div>
                <div>
                  <dt>Updated</dt>
                  <dd>{{ relativeTime(device.updated_at) }}</dd>
                </div>
              </dl>
            </div>
            <div v-if="device.current_version_id" class="card__footer">
              <router-link :to="`${devicePath}/versions`" class="text-muted">All versions</router-link>
              <q-btn outline dense :label="canEdit ? 'Edit script' : 'View script'" :to="`${devicePath}/script`" />
            </div>
          </section>
        </div>
      </template>

      <template v-else-if="activeTab === 'control'">
        <header class="page-header"><h1 class="page-title">Control</h1></header>
        <div :key="`${projectId}/${deviceId}`" class="stack">
          <DeviceMethodsPanel
            :project-id="projectId"
            :device-id="deviceId"
            @loaded="methodNames = $event"
          />
          <DeviceWebhooksPanel
            :project-id="projectId"
            :device-id="deviceId"
            :methods="methodNames"
          />
        </div>
      </template>

      <DeviceMetricsPanel
        v-else-if="activeTab === 'metrics'"
        :project-id="projectId"
        :device-id="deviceId"
      />
      <DeviceStatePanel
        v-else-if="activeTab === 'state'"
        :project-id="projectId"
        :device-id="deviceId"
      />
      <DeviceAlertsPanel
        v-else-if="activeTab === 'alerts'"
        :key="`${projectId}/${deviceId}`"
        :project-id="projectId"
        :device-id="deviceId"
      />
      <DeviceKvPanel
        v-else-if="activeTab === 'storage'"
        :project-id="projectId"
        :device-id="deviceId"
      />
      <DeviceLogs v-else-if="activeTab === 'logs'" :project-id="projectId" :device-id="deviceId" />

      <template v-else-if="activeTab === 'script'">
        <header class="page-header items-center">
          <h1 class="page-title">{{ canEdit ? 'Script Editor' : 'Script' }}</h1>
          <q-select
            v-if="canEdit"
            v-model="selectedTemplate"
            :options="templates"
            display-value="Load Template"
            aria-label="Load Template"
            outlined
            emit-value
            map-options
            style="min-width: 200px"
            @update:model-value="loadTemplate"
          />
        </header>

        <div class="card">
          <div class="script-editor">
            <CodeEditor :key="deviceId" v-model="scriptContent" :check="checkScript" :readonly="!canEdit" />
          </div>
          <div v-if="canEdit" class="card__footer">
            <q-input
              v-model="deployMessage"
              outlined
              aria-label="Deployment message (optional)"
              placeholder="Deployment message (optional)"
              class="fill deploy-message"
              maxlength="500"
            />
            <span :class="{ 'text-negative': isScriptTooLarge }">
              {{ scriptContent.length.toLocaleString() }} / 1,048,576 characters
              <strong v-if="isScriptTooLarge"> - Script too large!</strong>
            </span>
            <q-btn
              unelevated
              color="primary"
              label="Deploy Script"
              :loading="deploying"
              :disable="!scriptContent.trim() || isScriptTooLarge"
              @click="deployScript"
            />
          </div>
        </div>
      </template>

      <template v-else-if="activeTab === 'versions'">
        <header class="page-header"><h1 class="page-title">Version History</h1></header>

        <ErrorNote v-if="versionsError" class="q-mb-md" :retry="() => fetchVersions(true)">
          Couldn't load version history: {{ versionsError }}
        </ErrorNote>
        <div v-else-if="loadingVersions && !versions.length" class="loading"><q-spinner size="24px" /></div>
        <div v-else-if="!versions.length" class="card">
          <EmptyState icon="history" title="No versions yet">
            Deploy your first script to create a version
          </EmptyState>
        </div>

        <q-table
          v-if="versions.length"
          :rows="versions"
          :columns="versionColumns"
          row-key="version_id"
          flat
          :rows-per-page-options="[10, 25, 50]"
          :hide-pagination="versions.length <= 10"
        >
          <template #body="props">
            <q-tr :props="props">
              <q-td key="version_id" :props="props">
                <span class="font-mono">{{ props.row.version_id.slice(0, 8) }}</span>
                <span v-if="props.row.is_current" class="badge badge--blue q-ml-sm">Current</span>
              </q-td>
              <q-td key="message" :props="props">
                <span :class="{ 'text-muted': !props.row.message }">{{ props.row.message || 'No message' }}</span>
              </q-td>
              <q-td key="created_at" :props="props" class="text-muted">
                {{ formatDate(props.row.created_at, { withTime: true }) }}
              </q-td>
              <q-td key="actions" :props="props">
                <q-btn
                  v-if="canEdit && !props.row.is_current"
                  flat
                  round
                  dense
                  icon="restore"
                  aria-label="Deploy this version"
                  :loading="rollingBackId === props.row.version_id"
                  :disable="rollingBackId !== null"
                  @click="promptRollback(props.row.version_id)"
                >
                  <q-tooltip>Deploy this version</q-tooltip>
                </q-btn>
                <q-btn
                  flat
                  round
                  dense
                  icon="visibility"
                  aria-label="View this version"
                  @click="viewVersion(props.row.version_id)"
                >
                  <q-tooltip>View</q-tooltip>
                </q-btn>
              </q-td>
            </q-tr>
          </template>
        </q-table>
      </template>

      <template v-else>
        <header class="page-header"><h1 class="page-title">Device Settings</h1></header>

        <p v-if="!canEdit" class="section-text">You can only view this project.</p>
        <div v-else class="stack">
          <q-form class="card" @submit="updateDevice">
            <div class="card__body stack">
              <h2 class="card__title">Device Details</h2>
              <q-input v-model="editForm.name" outlined label="Device Name" />
              <q-input v-model="editForm.description" outlined label="Description" type="textarea" rows="3" />
            </div>
            <div class="setting">
              <div class="fill">
                <div class="text-weight-medium">Mute alerts</div>
                <div class="text-muted">Send nothing when this device goes offline or its script fails.</div>
              </div>
              <q-toggle v-model="editForm.alertsMuted" aria-label="Mute alerts" />
            </div>
            <div class="setting">
              <div class="fill">
                <div class="text-weight-medium">Automatic rollback</div>
                <div class="text-muted">Go back to the previous version when a deploy fails.</div>
              </div>
              <q-toggle v-model="editForm.autoRollback" aria-label="Automatic rollback" />
            </div>
            <div class="setting">
              <div class="fill">
                <div class="text-weight-medium">Keep awake</div>
                <div class="text-muted">No deep sleep, to update or examine the device.</div>
              </div>
              <q-toggle v-model="editForm.keepAwake" aria-label="Keep awake" />
            </div>
            <div class="card__footer">
              <q-btn unelevated color="primary" label="Save Changes" type="submit" :loading="saving" />
            </div>
          </q-form>

          <div v-if="isOwner" class="card card--danger">
            <div class="card__body">
              <h2 class="card__title">Delete Device</h2>
              <p class="card__text">
                Permanently delete this device and all its scripts. This action cannot be undone.
              </p>
            </div>
            <div class="card__footer">
              <q-btn unelevated color="negative" label="Delete Device" @click="showDeleteDialog = true" />
            </div>
          </div>
        </div>
      </template>
    </template>

    <FlashDeviceDialog
      v-if="device"
      v-model="showFlashDialog"
      :project-id="projectId"
      :device-id="deviceId"
      :has-script="!!device.current_version_id"
      :mqtt-port="auth.user?.server?.mqtt_port ?? null"
      :transport="transport"
    />

    <WifiSetupDialog
      v-if="device"
      v-model="showWifiDialog"
      :project-id="projectId"
      :device-id="deviceId"
    />

    <q-dialog v-model="showEditDialog">
      <q-card>
        <q-card-section><h2 class="dialog-title">Edit Device</h2></q-card-section>
        <q-card-section class="stack">
          <q-input v-model="editForm.name" outlined autofocus label="Name" />
          <q-input v-model="editForm.description" outlined label="Description" type="textarea" rows="3" />
        </q-card-section>
        <q-card-actions>
          <q-btn v-close-popup flat label="Cancel" />
          <q-btn unelevated color="primary" label="Save" :loading="saving" @click="updateDevice" />
        </q-card-actions>
      </q-card>
    </q-dialog>

    <q-dialog v-model="showDeleteDialog">
      <q-card>
        <q-card-section><h2 class="dialog-title">Delete Device</h2></q-card-section>
        <q-card-section>
          Are you sure you want to delete <strong>{{ deviceId }}</strong>? This action cannot be undone.
        </q-card-section>
        <q-card-actions>
          <q-btn v-close-popup flat label="Cancel" />
          <q-btn unelevated color="negative" label="Delete" :loading="deleting" @click="deleteDevice" />
        </q-card-actions>
      </q-card>
    </q-dialog>

    <q-dialog v-model="showVersionDialog">
      <q-card class="version-card">
        <q-card-section class="dialog-head">
          <h2 class="dialog-title">Version {{ viewingVersion?.version_id?.slice(0, 8) }}</h2>
          <div class="row no-wrap">
            <q-btn flat round dense icon="content_copy" aria-label="Copy script to clipboard" @click="copyViewingScript" />
            <q-btn v-close-popup flat round dense icon="close" aria-label="Close" class="q-ml-sm" />
          </div>
        </q-card-section>
        <div class="version-view">
          <CodeEditor :model-value="viewingVersion?.script ?? ''" readonly />
        </div>
      </q-card>
    </q-dialog>

    <q-dialog v-model="showRollbackDialog">
      <q-card>
        <q-card-section><h2 class="dialog-title">Deploy this version?</h2></q-card-section>
        <q-card-section>
          This replaces the script currently running on
          <strong>{{ device?.name || deviceId }}</strong> with version
          <code>{{ pendingRollbackId?.slice(0, 8) }}</code>. The device will reload its script.
        </q-card-section>
        <q-card-actions>
          <q-btn v-close-popup flat label="Cancel" />
          <q-btn
            unelevated
            color="primary"
            label="Deploy version"
            :loading="rollingBackId !== null"
            @click="confirmRollback"
          />
        </q-card-actions>
      </q-card>
    </q-dialog>
  </q-page>
</template>

<script setup lang="ts">
import { ref, computed, defineAsyncComponent, onMounted, onUnmounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useQuasar } from 'quasar';
import EmptyState from '@/components/EmptyState.vue';
import ErrorNote from '@/components/ErrorNote.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import DeviceLogs from '@/components/DeviceLogs.vue';
import DeviceStatePanel from '@/components/DeviceStatePanel.vue';
import FlashDeviceDialog from '@/components/FlashDeviceDialog.vue';
import WifiSetupDialog from '@/components/WifiSetupDialog.vue';
import DeviceAlertsPanel from '@/components/DeviceAlertsPanel.vue';
import DeviceKvPanel from '@/components/DeviceKvPanel.vue';
import DeviceMethodsPanel from '@/components/DeviceMethodsPanel.vue';
import DeviceWebhooksPanel from '@/components/DeviceWebhooksPanel.vue';
import DeviceMetricsPanel from '@/components/metrics/DeviceMetricsPanel.vue';
import { provideProjectRole } from '@/composables/useProjectRole';
import { useAuth } from '@/composables/useAuth';
import { useScriptEditor } from '@/composables/useScriptEditor';
import { isBoard } from '@/lib/boards';
import { formatDate, relativeTime } from '@/lib/time';
import { formatFirmwareLabel } from '@/lib/firmwareLabel';
import { deviceService, type Device, type ScriptRollback } from '@/services/api.service';

// CodeMirror is large, so only the Script tab and the version dialog load it.
const CodeEditor = defineAsyncComponent(() => import('@/components/CodeEditor.vue'));

const route = useRoute();
const router = useRouter();
const $q = useQuasar();
const auth = useAuth();

const projectId = ref(route.params.projectId as string);
const deviceId = ref(route.params.deviceId as string);
const device = ref<Device | null>(null);
const { canEdit, isOwner } = provideProjectRole(computed(() => device.value?.role));
const loading = ref(true);
const loadError = ref<string | null>(null);
const connected = ref(false);
const sleepingUntil = ref<number | null>(null);
const transport = ref<string | null>(null);
const liveFirmwareVersion = ref<string | null>(null);
const rollback = ref<ScriptRollback | null>(null);
const liveDeviceType = ref<string | null>(null);
const activeTab = computed(() => (route.params.tab as string) || 'overview');
const devicePath = computed(() => `/projects/${projectId.value}/devices/${deviceId.value}`);
const methodNames = ref<string[]>([]);
const saving = ref(false);
const deleting = ref(false);

const showFlashDialog = ref(false);
const showWifiDialog = ref(false);
const showEditDialog = ref(false);
const showDeleteDialog = ref(false);

const editForm = ref({
  name: '',
  description: '',
  alertsMuted: false,
  autoRollback: true,
  keepAwake: false,
});

// Authoritative live connection state from the device's Durable Object (same
// source as the project list's online/offline column), not a client-side
// last-seen guess — so the chip can't disagree with the list view.
const isOnline = computed(() => connected.value);
const status = computed(() => {
  if (isOnline.value) return { status: 'online' };
  if (!sleepingUntil.value) return { status: 'offline' };
  return {
    status: 'asleep',
    label: `Asleep until ${formatDate(sleepingUntil.value, { withTime: true })}`,
  };
});

// Script tab: editor, deploy/rollback, and version list state live in the
// composable (useScriptEditor.ts) to keep this page under the LOC guideline.
const {
  scriptContent,
  deployMessage,
  selectedTemplate,
  deploying,
  versions,
  loadingVersions,
  versionsError,
  viewingVersion,
  showVersionDialog,
  showRollbackDialog,
  pendingRollbackId,
  rollingBackId,
  versionColumns,
  isScriptTooLarge,
  templates,
  fetchTemplates,
  loadTemplate,
  fetchCurrentScript,
  fetchVersions,
  deployScript,
  viewVersion,
  promptRollback,
  confirmRollback,
  checkScript,
  copyViewingScript,
  resetForDeviceSwitch,
} = useScriptEditor({
  projectId,
  deviceId,
  $q,
  board: computed(() => {
    const type = liveDeviceType.value ?? device.value?.device_type;
    return isBoard(type) ? type : null;
  }),
  // fetchDevice is declared below; the closure only runs on deploy clicks.
  onDeployed: () => fetchDevice(),
});

// Cancels an in-flight device fetch when the user navigates to a different
// device, so a slow earlier response can't clobber the newer one.
let fetchController: AbortController | null = null;

const fetchDevice = async () => {
  fetchController?.abort();
  const controller = new AbortController();
  fetchController = controller;
  try {
    loading.value = !device.value;
    loadError.value = null;
    device.value = await deviceService.getById(
      projectId.value,
      deviceId.value,
      controller.signal,
    );
    editForm.value = {
      name: device.value.name || '',
      description: device.value.description || '',
      alertsMuted: device.value.alerts_muted ?? false,
      autoRollback: device.value.auto_rollback ?? true,
      keepAwake: device.value.keep_awake ?? false,
    };
    void refreshStatus(controller.signal);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return;
    console.error('Error fetching device:', error);
    loadError.value = error instanceof Error ? error.message : 'Failed to load device';
  } finally {
    if (fetchController === controller) {
      loading.value = false;
      fetchController = null;
    }
  }
};

const refreshStatus = async (signal?: AbortSignal) => {
  try {
    const status = await deviceService.getStatus(projectId.value, deviceId.value, signal);
    connected.value = status.connected;
    sleepingUntil.value = status.sleeping_until ?? null;
    transport.value = status.transport ?? null;
    liveFirmwareVersion.value = status.firmware_version;
    liveDeviceType.value = status.device_type;
    rollback.value = status.rollback ?? null;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return;
    // Status is best-effort; fall back to offline rather than blocking the page.
    // Reset the live firmware refs too, so a failed fetch can't leak the
    // previously-viewed device's firmware onto this page.
    connected.value = false;
    transport.value = null;
    sleepingUntil.value = null;
    liveFirmwareVersion.value = null;
    liveDeviceType.value = null;
    rollback.value = null;
  }
};

// Prefers the live status fields (null = legacy firmware that does not report
// a version) and falls back to the persisted last-known values on the device
// row, then to a plain "Unknown".
const firmwareLabel = computed(() =>
  formatFirmwareLabel(
    liveFirmwareVersion.value ?? device.value?.firmware_version,
    liveDeviceType.value ?? device.value?.device_type,
  ),
);

const updateDevice = async () => {
  try {
    saving.value = true;
    await deviceService.update(projectId.value, deviceId.value, {
      name: editForm.value.name || undefined,
      description: editForm.value.description || undefined,
      alerts_muted: editForm.value.alertsMuted,
      auto_rollback: editForm.value.autoRollback,
      keep_awake: editForm.value.keepAwake,
    });
    $q.notify({ type: 'positive', message: 'Device updated' });
    showEditDialog.value = false;
    await fetchDevice();
  } catch (error) {
    console.error('Error updating device:', error);
    const message = error instanceof Error ? error.message : 'Failed to update device';
    $q.notify({ type: 'negative', message });
  } finally {
    saving.value = false;
  }
};

const deleteDevice = async () => {
  try {
    deleting.value = true;
    await deviceService.delete(projectId.value, deviceId.value);
    $q.notify({ type: 'positive', message: 'Device deleted' });
    void router.push(`/projects/${projectId.value}`);
  } catch (error) {
    console.error('Error deleting device:', error);
    const message = error instanceof Error ? error.message : 'Failed to delete device';
    $q.notify({ type: 'negative', message });
  } finally {
    deleting.value = false;
  }
};

watch(activeTab, (tab) => {
  if (tab === 'script') {
    void fetchTemplates();
    if (!scriptContent.value) void fetchCurrentScript();
  }
  if (tab === 'versions') void fetchVersions();
}, { immediate: true });

watch([() => route.params.projectId, () => route.params.deviceId], ([newProject, newDevice]) => {
  if (newProject && newDevice) {
    projectId.value = newProject as string;
    deviceId.value = newDevice as string;
    device.value = null;
    // This page stays mounted when navigating between devices of the same
    // route, so every device-scoped bit of state must reset here - otherwise
    // the Script tab would show (and deploy!) the previous device's code.
    resetForDeviceSwitch();
    // A dialog left open across a device switch acts on the NEW device's refs
    // at click time (deleteDevice/updateDevice read projectId/deviceId then) -
    // close both and blank the edit form so nothing can target the wrong
    // device. fetchDevice repopulates editForm on success.
    showEditDialog.value = false;
    showDeleteDialog.value = false;
    editForm.value = { name: '', description: '', alertsMuted: false, autoRollback: true, keepAwake: false };
    void fetchDevice();
    void fetchCurrentScript();
    void fetchVersions();
  }
});

onMounted(() => {
  void fetchDevice();
});

onUnmounted(() => {
  fetchController?.abort();
});
</script>


<style scoped lang="scss">
.script-editor {
  overflow: hidden;
  border-radius: 11px 11px 0 0;
  height: calc(100vh - 290px);
  min-height: 320px;
}

.deploy-message {
  min-width: 220px;
}

.setting {
  display: flex;
  align-items: center;
  gap: 24px;
  padding: 16px 16px 16px 24px;
  border-top: 1px solid var(--border);
}

.version-card {
  width: 960px !important;
  max-width: calc(100vw - 32px) !important;
}

.version-view {
  height: 70vh;
  border-top: 1px solid var(--border);
}
</style>
