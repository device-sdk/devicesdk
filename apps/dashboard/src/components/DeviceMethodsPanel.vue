<template>
  <section class="q-mb-xl">
    <div class="text-subtitle1 text-weight-bold q-mb-sm">Methods</div>
    <p class="text-body2 text-grey-7 q-mb-md">
      Run a public method of the deployed script. Separate the arguments with commas.
    </p>

    <q-banner v-if="error" dense rounded class="bg-red-1 text-negative q-mb-md">{{ error }}</q-banner>

    <q-list v-if="methods.length" separator bordered class="rounded-borders">
      <q-item v-for="method in methods" :key="method.name">
        <q-item-section>
          <form class="row items-center q-gutter-sm" @submit.prevent="run(method.name)">
            <span class="font-mono method-name">{{ method.name }}</span>
            <q-input
              v-if="method.params"
              v-model="args[method.name]"
              outlined
              dense
              class="col"
              :placeholder="method.params"
              :aria-label="`Arguments of ${method.name}`"
              autocomplete="off"
            />
            <q-space v-else />
            <q-btn
              unelevated
              color="primary"
              label="Run"
              type="submit"
              :aria-label="`Run ${method.name}`"
              :loading="running[method.name] ?? false"
            />
          </form>
          <pre
            v-if="results[method.name]"
            class="method-result font-mono q-mt-sm q-mb-none"
            :class="{ 'text-negative': results[method.name]?.failed }"
            >{{ results[method.name]?.text }}</pre
          >
        </q-item-section>
      </q-item>
    </q-list>
    <div v-else-if="!loading && !error" class="text-center q-pa-lg text-grey-6">
      {{
        available
          ? 'The deployed script has no public methods.'
          : 'The deployed script does not load. See the logs.'
      }}
    </div>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { parseArguments } from '@/lib/parseValue';
import { methodService, type DeviceMethod } from '@/services/api.service';

const props = defineProps<{ projectId: string; deviceId: string }>();
const emit = defineEmits<{ loaded: [names: string[]] }>();

const methods = ref<DeviceMethod[]>([]);
const available = ref(true);
const loading = ref(true);
const error = ref<string | null>(null);
const args = ref<Record<string, string>>({});
const running = ref<Record<string, boolean>>({});
const results = ref<Record<string, { text: string; failed: boolean }>>({});

const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'Request failed');

const run = async (name: string) => {
  running.value[name] = true;
  try {
    const value = await methodService.call(
      props.projectId,
      props.deviceId,
      name,
      parseArguments(args.value[name] ?? ''),
    );
    const text = value === null ? 'Done' : JSON.stringify(value, null, 2);
    results.value[name] = { text, failed: false };
  } catch (err) {
    results.value[name] = { text: messageOf(err), failed: true };
  } finally {
    running.value[name] = false;
  }
};

onMounted(async () => {
  try {
    const result = await methodService.list(props.projectId, props.deviceId);
    methods.value = result.methods;
    available.value = result.available;
    emit(
      'loaded',
      result.methods.map((method) => method.name),
    );
  } catch (err) {
    error.value = messageOf(err);
  } finally {
    loading.value = false;
  }
});
</script>

<style scoped lang="scss">
.method-name {
  min-width: 10rem;
}

.method-result {
  max-height: 16rem;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
