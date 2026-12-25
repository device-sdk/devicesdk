<template>
  <div class="device-logs">
    <header class="page-header items-center">
      <div class="toolbar q-mb-none">
        <h1 class="page-title">Logs</h1>
        <StatusBadge :status="status" />
        <span v-if="reconnecting" class="badge badge--amber">Reconnecting...</span>
      </div>
      <div class="page-actions">
        <q-select
          v-model="levelFilter"
          :options="levelOptions"
          aria-label="Level"
          outlined
          emit-value
          map-options
          style="min-width: 140px"
        />
        <q-btn outline label="Clear" aria-label="Clear logs" style="min-height: 40px" @click="clearLogs" />
      </div>
    </header>

    <div v-if="!historyLoaded" class="loading"><q-spinner size="24px" /> Loading recent logs...</div>

    <div v-else-if="filteredLogs.length === 0" class="card">
      <EmptyState icon="article" title="No logs yet">
        Logs from console.log, console.warn, etc. in your device script will appear here in real time.
      </EmptyState>
    </div>

    <div v-else class="logs" tabindex="0" role="log" aria-label="Device logs">
      <div v-for="log in renderedLogs" :key="log.id" class="log" :class="`log--${log.level}`">
        <span class="log__time">{{ log.time }}</span>
        <span class="log__level">{{ log.level }}</span>
        <span class="log__message">{{ log.display }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import EmptyState from '@/components/EmptyState.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import { ref, computed, onMounted, onUnmounted, toRef } from 'vue';
import { useQuasar } from 'quasar';
import { useDeviceStream } from '@/composables/useDeviceStream';

const props = defineProps<{
  projectId: string;
  deviceId: string;
}>();

const $q = useQuasar();
const levelFilter = ref<string | null>(null);

// This panel stays WS-only for live tailing. The watcher WebSocket sends up
// to `backfillLimit` recent entries on connect (replay frames) followed by
// `history_complete`, then live events. A stateless paging GET also exists
// at /v1/projects/:projectId/devices/:deviceId/logs (see
// apps/server/src/endpoints/logs/listLogs.ts) for scripts and MCP tools that
// don't want to hold a socket open, but the dashboard has no need for it.
// Pass the ids as refs: this panel stays mounted when navigating between
// devices of the same route, and useDeviceStream re-opens the socket for the
// new ids (resetting the buffered logs) when they change.
const {
  streamedLogs,
  deviceStatus,
  reconnecting,
  historyLoaded,
  connect,
  disconnect,
  clearLogs: clearStreamLogs,
} = useDeviceStream(toRef(props, 'projectId'), toRef(props, 'deviceId'), {
  backfillLimit: 100,
});

const status = computed(() => {
  if (deviceStatus.value.connected) return 'online';
  return deviceStatus.value.sleepingUntil ? 'asleep' : 'offline';
});

const filteredLogs = computed(() => {
  if (!levelFilter.value) return streamedLogs.value;
  return streamedLogs.value.filter((log) => log.level === levelFilter.value);
});

// Precompute the display string + timestamp once per log (instead of parsing
// JSON and formatting dates for every row on every re-render).
const renderedLogs = computed(() =>
  filteredLogs.value.map((log) => ({
    id: log.id,
    level: log.level,
    time: formatTimestamp(log.created_at),
    display: formatMessage(log.message),
  })),
);

const levelOptions = [
  { label: 'All Levels', value: null },
  { label: 'Debug', value: 'debug' },
  { label: 'Info', value: 'info' },
  { label: 'Log', value: 'log' },
  { label: 'Warn', value: 'warn' },
  { label: 'Error', value: 'error' },
];

const formatTimestamp = (ts: number): string => {
  const date = new Date(ts);
  const time = date.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  // Prefix the date for backfilled entries that aren't from today, so old rows
  // aren't ambiguous when history spans multiple days.
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return time;
  const day = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return `${day} ${time}`;
};

const formatMessage = (message: string): string => {
  try {
    const parsed = JSON.parse(message);
    if (Array.isArray(parsed)) {
      return parsed.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join(' ');
    }
    return message;
  } catch {
    return message;
  }
};

const clearLogs = () => {
  $q.dialog({
    title: 'Clear logs?',
    message:
      'This clears the logs from this view. New logs keep streaming, and recent history reloads if the connection drops.',
    cancel: { label: 'Cancel', flat: true },
    ok: { label: 'Clear', color: 'negative', unelevated: true },
  }).onOk(() => {
    clearStreamLogs();
  });
};

onMounted(() => {
  connect();
});

onUnmounted(() => {
  disconnect();
});
</script>


<style lang="scss" scoped>
.logs {
  height: calc(100vh - 220px);
  min-height: 320px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--bg);
  font: 13px/20px var(--font-mono);
}

.log {
  display: flex;
  gap: 16px;
  padding: 5px 16px;

  &:hover {
    background: var(--bg-hover);
  }

  &__time {
    flex: none;
    color: var(--text-faint);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  &__level {
    flex: none;
    width: 40px;
    color: var(--text-muted);
  }

  &__message {
    min-width: 0;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }

  &--info &__level {
    color: var(--blue-text);
  }

  &--warn {
    background: var(--amber-bg);
    color: var(--amber-text);
  }

  &--error {
    background: var(--red-bg);
    color: var(--red-text);
  }

  &--warn &__level,
  &--error &__level {
    color: inherit;
  }

  @media (max-width: 599px) {
    flex-wrap: wrap;
    gap: 0 12px;

    &__message {
      width: 100%;
    }
  }
}
</style>
