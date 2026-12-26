<template>
  <q-dialog :model-value="modelValue" @update:model-value="$emit('update:modelValue', $event)">
    <q-card>
      <DialogHead title="Add Device">Register a new device in this project</DialogHead>

      <template v-if="step === 1">
        <q-card-section>
          <h3 class="card__title q-mb-sm">Recommended: Use the CLI</h3>
          <p>
            The best way to add a device is by defining it in your <code>devicesdk.ts</code>
            configuration file:
          </p>
          <pre class="code-box q-mb-md">export default {
  devices: {
    'my-device': {
      main: './src/devices/my-device.ts',
      className: 'MyDevice',
      deviceType: 'esp32c3',
      wifi: { ssid: 'MyWifi', password: 'secret' }
    }
  }
}</pre>
          <p>Then deploy your project. This registers the device and deploys its script.</p>
          <CommandBlock command="npx @devicesdk/cli deploy" />
        </q-card-section>
        <q-card-actions>
          <q-btn v-close-popup flat label="Cancel" />
          <q-btn unelevated color="primary" label="Create manually instead" @click="step = 2" />
        </q-card-actions>
      </template>

      <q-form v-else @submit="onSubmit">
        <q-card-section class="stack">
          <q-input
            v-model="form.deviceId"
            outlined
            autofocus
            label="Device Slug"
            placeholder="e.g., living-room-sensor"
            input-class="font-mono"
            hint="Unique identifier within this project"
            :rules="SLUG_RULES"
          />
          <q-input v-model="form.name" outlined label="Device Name (optional)" placeholder="e.g., Living Room Temperature Sensor" maxlength="100" />
          <q-input
            v-model="form.description"
            outlined
            type="textarea"
            rows="3"
            label="Description (optional)"
            placeholder="Describe this device..."
            maxlength="500"
          />
        </q-card-section>
        <q-card-actions>
          <q-btn flat label="Back" @click="step = 1" />
          <q-btn unelevated color="primary" label="Add Device" type="submit" :loading="submitting" />
        </q-card-actions>
      </q-form>
    </q-card>
  </q-dialog>
</template>

<script setup lang="ts">
import CommandBlock from '@/components/CommandBlock.vue';
import DialogHead from '@/components/DialogHead.vue';
import { ref, watch } from 'vue';
import { useQuasar } from 'quasar';
import { slugRules } from '@/lib/slugRules';
import { deviceService } from '@/services/api.service';

const props = defineProps<{
  modelValue: boolean;
  projectId: string;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: boolean];
  'device-created': [];
}>();

const $q = useQuasar();
const SLUG_RULES = slugRules('Device');
const submitting = ref(false);
const step = ref(1);
const form = ref({
  deviceId: '',
  name: '',
  description: '',
});

const onSubmit = async () => {
  try {
    submitting.value = true;
    await deviceService.create(props.projectId, {
      device_id: form.value.deviceId,
      name: form.value.name || undefined,
      description: form.value.description || undefined,
    });

    $q.notify({
      type: 'positive',
      message: `Device "${form.value.deviceId}" added successfully`,
    });

    emit('device-created');
    emit('update:modelValue', false);
    resetForm();
  } catch (error) {
    console.error('Device creation error:', error);
    const message = error instanceof Error ? error.message : 'Failed to add device';
    $q.notify({
      type: 'negative',
      message,
      timeout: 5000,
    });
  } finally {
    submitting.value = false;
  }
};

const resetForm = () => {
  form.value = { deviceId: '', name: '', description: '' };
  step.value = 1;
};

watch(
  () => props.modelValue,
  (newVal) => {
    if (!newVal) {
      resetForm();
    }
  }
);
</script>

