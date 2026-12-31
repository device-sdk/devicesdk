<template>
  <q-dialog
    :model-value="modelValue"
    @update:model-value="$emit('update:modelValue', $event)"
    @before-show="load"
  >
    <q-card>
      <DialogHead title="Change the Wi-Fi" />
      <q-card-section>
        <div v-if="loading" class="text-center"><q-spinner size="24px" /></div>
        <div v-else-if="error">{{ error }}</div>
        <WifiSetupSteps
          v-else-if="setup"
          intro="The device opens its own network when it has no Wi-Fi for five minutes, or one minute after a restart."
          v-bind="setup"
        />
      </q-card-section>
    </q-card>
  </q-dialog>
</template>

<script setup lang="ts">
import DialogHead from '@/components/DialogHead.vue';
import { ref } from 'vue';
import { deviceService } from '@/services/api.service';
import WifiSetupSteps from '@/components/WifiSetupSteps.vue';

const props = defineProps<{ modelValue: boolean; projectId: string; deviceId: string }>();
defineEmits<{ 'update:modelValue': [value: boolean] }>();

const setup = ref<{ network: string; password: string } | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);

async function load() {
  loading.value = true;
  error.value = null;
  try {
    setup.value = await deviceService.getWifiSetup(props.projectId, props.deviceId);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}
</script>

