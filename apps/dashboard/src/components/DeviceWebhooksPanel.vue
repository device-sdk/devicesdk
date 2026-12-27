<template>
  <section>
    <h2 class="section-title">Webhooks</h2>
    <p class="section-text">
      A URL that lets another service run one method. It
      <a href="https://docs.devicesdk.com/guides/actions/#signing-requests" target="_blank" rel="noopener"
        >signs each request</a
      >
      with the secret of the webhook.
    </p>

    <q-form v-if="isOwner" class="form-line q-mb-md" @submit="create">
      <q-select
        v-model="method"
        :options="methods"
        :display-value="method || 'Choose a method'"
        outlined
        aria-label="Method"
        style="max-width: 280px"
      />
      <q-btn
        unelevated
        color="primary"
        label="Create webhook"
        type="submit"
        :loading="saving"
        :disable="!method"
      />
    </q-form>

    <ErrorNote v-if="error" class="q-mb-md">{{ error }}</ErrorNote>

    <div v-if="created" class="note note--green q-mb-md">
      <div class="fill">
        Copy the secret now, it is not shown again.
        <div class="font-mono break-all">URL: {{ urlOf(created.path) }}</div>
        <div class="font-mono break-all">Secret: {{ created.secret }}</div>
      </div>
      <q-btn flat dense label="Copy secret" @click="copy(created.secret)" />
      <q-btn flat dense label="Done" @click="created = null" />
    </div>

    <div v-if="webhooks.length" class="rows">
      <div v-for="webhook in webhooks" :key="webhook.id" class="row-item">
        <div class="fill">
          <div class="row-item__title font-mono">{{ webhook.method }}</div>
          <div class="row-item__text break-all">{{ urlOf(webhook.path) }}</div>
        </div>
        <span class="text-muted">
          {{ webhook.last_used_at ? `last used ${relativeTime(webhook.last_used_at)}` : 'never used' }}
        </span>
        <div class="row no-wrap">
          <q-btn
            flat
            round
            dense
            icon="content_copy"
            :aria-label="`Copy the URL of ${webhook.method}`"
            @click="copy(urlOf(webhook.path))"
          />
          <q-btn
            v-if="isOwner"
            flat
            round
            dense
            icon="delete"
            :aria-label="`Delete the webhook of ${webhook.method}`"
            @click="confirmDelete(webhook)"
          />
        </div>
      </div>
    </div>
    <div v-else-if="!loading && !error" class="card">
      <EmptyState icon="webhook" title="No webhooks yet" />
    </div>
  </section>
</template>

<script setup lang="ts">
import EmptyState from '@/components/EmptyState.vue';
import ErrorNote from '@/components/ErrorNote.vue';
import { onMounted, ref } from 'vue';
import { copyToClipboard, useQuasar } from 'quasar';
import { useProjectRole } from '@/composables/useProjectRole';
import { relativeTime } from '@/lib/time';
import { webhookService, type DeviceWebhook } from '@/services/api.service';

const props = defineProps<{ projectId: string; deviceId: string; methods: string[] }>();
const { isOwner } = useProjectRole();
const $q = useQuasar();

const webhooks = ref<DeviceWebhook[]>([]);
const created = ref<{ path: string; secret: string } | null>(null);
const method = ref<string | null>(null);
const loading = ref(true);
const saving = ref(false);
const error = ref<string | null>(null);

const urlOf = (path: string) => `${window.location.origin}${path}`;

const run = async (work: () => Promise<void>) => {
  error.value = null;
  try {
    await work();
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'Request failed';
  }
};

const load = async () => {
  webhooks.value = await webhookService.list(props.projectId, props.deviceId);
};

const create = async () => {
  const name = method.value;
  if (!name) return;
  saving.value = true;
  await run(async () => {
    created.value = await webhookService.create(props.projectId, props.deviceId, name);
    method.value = null;
    await load();
  });
  saving.value = false;
};

const confirmDelete = (webhook: DeviceWebhook) => {
  $q.dialog({
    title: 'Delete webhook?',
    message: 'The service that uses this URL can no longer call the device.',
    cancel: true,
    ok: { label: 'Delete', color: 'negative', unelevated: true },
  }).onOk(() => {
    void run(async () => {
      await webhookService.delete(props.projectId, props.deviceId, webhook.id);
      await load();
    });
  });
};

const copy = async (text: string) => {
  await copyToClipboard(text);
  $q.notify({ type: 'positive', message: 'Copied' });
};

onMounted(async () => {
  await run(load);
  loading.value = false;
});
</script>

