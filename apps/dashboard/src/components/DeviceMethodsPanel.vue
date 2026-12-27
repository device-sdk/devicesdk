<template>
  <section>
    <h2 class="section-title">Methods</h2>
    <p class="section-text">
      {{
        canEdit
          ? 'Run a public method of the deployed script. Separate the arguments with commas.'
          : 'The public methods of the deployed script. You can only view this project.'
      }}
    </p>

    <ErrorNote v-if="error">{{ error }}</ErrorNote>

    <div v-if="methods.length" class="rows">
      <form
        v-for="method in methods"
        :key="method.name"
        class="row-item method"
        @submit.prevent="run(method.name)"
      >
        <span class="font-mono method__name">{{ method.name }}</span>
        <q-input
          v-if="canEdit && method.params"
          v-model="args[method.name]"
          outlined
          class="fill"
          input-class="font-mono"
          :placeholder="method.params"
          :aria-label="`Arguments of ${method.name}`"
          autocomplete="off"
        />
        <span v-else class="fill font-mono text-muted">{{ method.params }}</span>
        <q-btn
          v-if="canEdit"
          outline
          label="Run"
          type="submit"
          :aria-label="`Run ${method.name}`"
          :loading="running[method.name] ?? false"
        />
        <pre
          v-if="results[method.name]"
          class="code-box method__result"
          :class="{ 'text-negative': results[method.name]?.failed }"
          >{{ results[method.name]?.text }}</pre
        >
      </form>
    </div>
    <div v-else-if="!loading && !error" class="card">
      <EmptyState icon="tune" title="No methods">
        {{
          available
            ? 'The deployed script has no public methods.'
            : 'The deployed script does not load. See the logs.'
        }}
      </EmptyState>
    </div>
  </section>
</template>

<script setup lang="ts">
import EmptyState from '@/components/EmptyState.vue';
import ErrorNote from '@/components/ErrorNote.vue';
import { onMounted, ref } from 'vue';
import { useProjectRole } from '@/composables/useProjectRole';
import { parseArguments } from '@/lib/parseValue';
import { methodService, type DeviceMethod } from '@/services/api.service';

const props = defineProps<{ projectId: string; deviceId: string }>();
const { canEdit } = useProjectRole();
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
.method {
  flex-wrap: wrap;

  .q-field {
    min-width: 160px;
  }

  &__name {
    min-width: min(160px, 100%);
    font-weight: 500;
  }

  &__result {
    width: 100%;
    max-height: 256px;
  }
}
</style>
