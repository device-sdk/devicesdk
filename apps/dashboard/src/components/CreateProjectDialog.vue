<template>
  <q-dialog :model-value="modelValue" @update:model-value="$emit('update:modelValue', $event)">
    <q-card>
      <DialogHead title="Create New Project">Set up a new IoT project</DialogHead>

      <template v-if="step === 1">
        <q-card-section>
          <h3 class="card__title q-mb-sm">Recommended: Use the CLI</h3>
          <p>
            The fastest way to create a project is the DeviceSDK CLI. This command creates one with
            all the necessary files and configuration:
          </p>
          <CommandBlock command="npx @devicesdk/cli init" />
        </q-card-section>
        <q-card-actions>
          <q-btn v-close-popup flat label="Cancel" />
          <q-btn unelevated color="primary" label="Create manually instead" @click="step = 2" />
        </q-card-actions>
      </template>

      <q-form v-else @submit="onSubmit">
        <q-card-section class="stack">
          <q-input
            v-model="form.projectId"
            outlined
            autofocus
            label="Project Slug"
            placeholder="e.g., smart-home-hub"
            input-class="font-mono"
            hint="URL-safe identifier (e.g., my-iot-project)"
            :rules="SLUG_RULES"
          />
          <q-input v-model="form.name" outlined label="Project Name (optional)" placeholder="e.g., Smart Home Hub" maxlength="100" />
          <q-input
            v-model="form.description"
            outlined
            type="textarea"
            rows="3"
            label="Description (optional)"
            placeholder="Describe your project..."
            maxlength="500"
          />
        </q-card-section>
        <q-card-actions>
          <q-btn flat label="Back" @click="step = 1" />
          <q-btn unelevated color="primary" label="Create Project" type="submit" :loading="submitting" />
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
import { projectService } from '@/services/api.service';

const props = defineProps<{
  modelValue: boolean;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: boolean];
  'project-created': [];
}>();

const $q = useQuasar();
const SLUG_RULES = slugRules('Project');
const submitting = ref(false);
const step = ref(1);
const form = ref({
  projectId: '',
  name: '',
  description: '',
});

const onSubmit = async () => {
  try {
    submitting.value = true;
    await projectService.create({
      project_slug: form.value.projectId,
      name: form.value.name || undefined,
      description: form.value.description || undefined,
    });

    $q.notify({
      type: 'positive',
      message: `Project "${form.value.projectId}" created successfully`,
    });

    emit('project-created');
    emit('update:modelValue', false);
    resetForm();
  } catch (error) {
    console.error('Project creation error:', error);
    const message = error instanceof Error ? error.message : 'Failed to create project';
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
  form.value = { projectId: '', name: '', description: '' };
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

