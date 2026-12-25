<template>
  <section>
    <div class="text-subtitle1 text-weight-bold q-mb-sm">Webhooks</div>
    <p class="text-body2 text-grey-7 q-mb-md">
      A URL that lets another service run one method. It
      <a
        href="https://docs.devicesdk.com/guides/actions/#signing-requests"
        target="_blank"
        rel="noopener"
        >signs each request</a
      >
      with the secret of the webhook.
    </p>

    <q-form class="row q-col-gutter-sm items-center q-mb-md" @submit="create">
      <div class="col-12 col-sm-4">
        <q-select v-model="method" :options="methods" outlined dense label="Method" />
      </div>
      <div class="col-auto">
        <q-btn
          unelevated
          color="primary"
          label="Create webhook"
          type="submit"
          :loading="saving"
          :disable="!method"
        />
      </div>
    </q-form>

    <q-banner v-if="error" dense rounded class="bg-red-1 text-negative q-mb-md">{{ error }}</q-banner>

    <q-banner v-if="created" rounded class="bg-green-1 text-green-10 q-mb-md">
      Copy the secret now, it is not shown again.
      <div class="font-mono webhook-secret">URL: {{ urlOf(created.path) }}</div>
      <div class="font-mono webhook-secret">Secret: {{ created.secret }}</div>
      <template #action>
        <q-btn flat label="Copy secret" @click="copy(created.secret)" />
        <q-btn flat label="Done" @click="created = null" />
      </template>
    </q-banner>

    <q-list v-if="webhooks.length" separator bordered class="rounded-borders">
      <q-item v-for="webhook in webhooks" :key="webhook.id">
        <q-item-section>
          <q-item-label class="font-mono">{{ webhook.method }}</q-item-label>
          <q-item-label caption class="webhook-secret">
            {{ urlOf(webhook.path) }} -
            {{
              webhook.last_used_at
                ? `last used ${formatDate(webhook.last_used_at, { withTime: true })}`
                : 'never used'
            }}
          </q-item-label>
        </q-item-section>
        <q-item-section side>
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
              flat
              round
              dense
              icon="delete"
              :aria-label="`Delete the webhook of ${webhook.method}`"
              @click="confirmDelete(webhook)"
            />
          </div>
        </q-item-section>
      </q-item>
    </q-list>
    <div v-else-if="!loading && !error" class="text-center q-pa-lg text-grey-6">No webhooks yet.</div>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { copyToClipboard, useQuasar } from 'quasar';
import { formatDate } from '@/lib/time';
import { webhookService, type DeviceWebhook } from '@/services/api.service';

const props = defineProps<{ projectId: string; deviceId: string; methods: string[] }>();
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
  $q.notify({ type: 'positive', message: 'Copied', position: 'top' });
};

onMounted(async () => {
  await run(load);
  loading.value = false;
});
</script>

<style scoped lang="scss">
.webhook-secret {
  word-break: break-all;
}
</style>
