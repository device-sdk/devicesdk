<template>
  <q-table
    v-if="devices.length"
    flat
    :rows="devices"
    :columns="COLUMNS"
    row-key="device_id"
    :rows-per-page-options="[10, 25, 50]"
    :hide-pagination="devices.length <= 10"
  >
    <template #body="props">
      <q-tr
        :props="props"
        class="clickable"
        tabindex="0"
        :aria-label="`Open device ${props.row.name || props.row.device_id}`"
        @click="open(props.row.device_id)"
        @keydown.enter="open(props.row.device_id)"
        @keydown.space.prevent="open(props.row.device_id)"
      >
        <q-td key="device_id" :props="props">
          <div class="text-weight-medium">{{ props.row.name || props.row.device_id }}</div>
          <div class="text-muted font-mono">{{ props.row.device_id }}</div>
        </q-td>
        <q-td key="status" :props="props"><StatusBadge :status="props.row.status" /></q-td>
        <q-td key="last_connected_at" :props="props" class="text-muted">
          {{ props.row.last_connected_at ? relativeTime(props.row.last_connected_at) : 'Never' }}
        </q-td>
        <q-td key="open" :props="props"><q-icon name="chevron_right" size="16px" class="text-muted" /></q-td>
      </q-tr>
    </template>
  </q-table>

  <div v-else class="card">
    <EmptyState icon="memory" title="No devices yet">
      <template v-if="canEdit">Add your first device to get started</template>
      <template v-if="canEdit" #actions>
        <q-btn unelevated color="primary" label="Add Device" @click="$emit('add')" />
      </template>
    </EmptyState>
  </div>
</template>

<script setup lang="ts">
import { useRouter } from 'vue-router';
import EmptyState from '@/components/EmptyState.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import { useProjectRole } from '@/composables/useProjectRole';
import { relativeTime } from '@/lib/time';
import type { DeviceSummary } from '@/services/api.service';

const props = defineProps<{ projectId: string; devices: DeviceSummary[] }>();
const { canEdit } = useProjectRole();
defineEmits<{ add: [] }>();

const router = useRouter();

const COLUMNS = [
  { name: 'device_id', label: 'Device', field: 'device_id', align: 'left' as const, sortable: true },
  { name: 'status', label: 'Status', field: 'status', align: 'left' as const, sortable: true },
  { name: 'last_connected_at', label: 'Last connected', field: 'last_connected_at', align: 'left' as const, sortable: true },
  { name: 'open', label: '', field: 'device_id', align: 'right' as const },
];

const open = (deviceId: string) => {
  void router.push(`/projects/${props.projectId}/devices/${deviceId}`);
};
</script>
