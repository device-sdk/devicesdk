<template>
  <section class="card">
    <div class="card__body">
      <div class="toolbar q-mb-none">
        <h2 class="card__title">Server backup</h2>
        <span v-if="state" class="badge" :class="state.color">{{ state.label }}</span>
      </div>
      <p class="card__text">
        The server saves a copy of everything each day.
        <a href="https://docs.devicesdk.com/guides/self-hosting/#daily-backup" target="_blank" rel="noopener">
          Copies outside the server and restore
        </a>
      </p>

      <ErrorNote v-if="error" class="q-mt-md" :retry="load">{{ error }}</ErrorNote>
      <ErrorNote v-if="daily?.error" class="q-mt-md">The last backup failed: {{ daily.error }}</ErrorNote>

      <dl v-if="daily" class="facts q-mt-md">
        <div>
          <dt>Last backup</dt>
          <dd>{{ dateOf(daily.last_success_at) ?? 'Never' }}</dd>
        </div>
        <div v-if="daily.enabled">
          <dt>Next backup</dt>
          <dd>{{ dateOf(daily.next_at) ?? 'Soon' }}</dd>
        </div>
        <div v-for="copy in daily.copies" :key="copy.target">
          <dt>{{ copy.target === 's3' ? 'Copy in S3' : 'Copy in the folder' }}</dt>
          <dd :class="{ 'text-negative': copy.error }">{{ copy.error ?? dateOf(copy.at) ?? 'Not yet' }}</dd>
        </div>
      </dl>
    </div>
    <div class="card__footer">
      <span v-if="daily">Keeps the last {{ daily.keep }} daily backups</span>
      <q-btn
        outline
        label="Back up now"
        :loading="running || daily?.running"
        :disable="!daily"
        @click="run"
      />
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import ErrorNote from '@/components/ErrorNote.vue';
import { formatDate } from '@/lib/time';
import { backupService, type DailyBackup } from '@/services/api.service';

const POLL_MS = 3000;

const daily = ref<DailyBackup | null>(null);
const error = ref<string | null>(null);
const running = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
let mounted = true;

const state = computed(() => {
  if (!daily.value) return null;
  const { enabled, error: failure, copies, last_success_at: last } = daily.value;
  if (daily.value.running) return { label: 'Running', color: 'badge--blue' };
  if (failure || copies.some((copy) => copy.error)) return { label: 'Failed', color: 'badge--red' };
  if (!enabled) return { label: 'Off', color: '' };
  return last ? { label: 'Healthy', color: 'badge--green' } : { label: 'Waiting', color: '' };
});

const dateOf = (iso: string | null) => (iso ? formatDate(Date.parse(iso), { withTime: true }) : null);

async function update(request: () => Promise<DailyBackup>) {
  clearTimeout(timer);
  try {
    daily.value = await request();
    error.value = null;
    if (daily.value.running && mounted) timer = setTimeout(() => void load(), POLL_MS);
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Request failed';
  }
}

const load = () => update(() => backupService.getDaily());

async function run() {
  running.value = true;
  await update(() => backupService.runDaily());
  running.value = false;
}

onMounted(load);
onUnmounted(() => {
  mounted = false;
  clearTimeout(timer);
});
</script>
