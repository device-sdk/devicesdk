<template>
  <div class="onboarding">
    <!-- No header-nav: steps advance via the in-step buttons only, so users
         can't click ahead to "Next Steps" before a project exists (which would
         leave "Go to Project" a dead no-op). -->
    <div class="onboarding__progress" role="progressbar" :aria-valuenow="currentStep" aria-valuemin="1" aria-valuemax="4">
      <span v-for="n in 4" :key="n" :class="{ done: n <= currentStep }" />
    </div>

    <div class="card">
      <template v-if="currentStep === 1">
        <div class="card__body">
          <h1 class="page-title">Welcome to DeviceSDK!</h1>
          <p class="card__text">
            Let's set up your first project. You'll be building IoT devices with TypeScript in minutes.
          </p>
        </div>
        <div class="card__footer">
          <q-btn unelevated color="primary" label="Get Started" @click="currentStep = 2" />
        </div>
      </template>

      <template v-else-if="currentStep === 2">
        <div class="card__body stack">
          <div>
            <h1 class="page-title">Install the CLI</h1>
            <p class="card__text">
              The CLI is how you'll build, deploy, and flash firmware to your devices.
            </p>
          </div>
          <CommandBlock command="npm install -g @devicesdk/cli" />
          <div>
            <CommandBlock command="devicesdk login" />
            <p class="card__text">
              This authenticates the CLI with your account so you can deploy scripts and flash devices.
            </p>
          </div>
        </div>
        <div class="card__footer">
          <q-btn outline label="Back" @click="currentStep = 1" />
          <q-btn unelevated color="primary" label="Next" @click="currentStep = 3" />
        </div>
      </template>

      <q-form v-else-if="currentStep === 3" @submit="onCreateProject">
        <div class="card__body stack">
          <div>
            <h1 class="page-title">Create a Project</h1>
            <p class="card__text">
              A project groups your devices, scripts, and configuration together.
            </p>
          </div>
          <ErrorNote v-if="createError">{{ createError }}</ErrorNote>
          <q-input
            v-model="form.projectSlug"
            outlined
            autofocus
            label="Project Slug"
            placeholder="e.g., smart-home-hub"
            input-class="font-mono"
            hint="URL-safe identifier (e.g., my-iot-project)"
            :rules="SLUG_RULES"
          />
          <q-input v-model="form.name" outlined label="Name (optional)" placeholder="e.g., Smart Home Hub" maxlength="100" />
          <q-input
            v-model="form.description"
            outlined
            type="textarea"
            rows="2"
            label="Description (optional)"
            placeholder="Describe your project..."
            maxlength="500"
          />
        </div>
        <div class="card__footer">
          <q-btn outline label="Back" @click="currentStep = 2" />
          <q-btn unelevated color="primary" label="Create Project" type="submit" :loading="creating" />
        </div>
      </q-form>

      <template v-else>
        <div class="card__body stack">
          <div>
            <h1 class="page-title">You're all set!</h1>
            <p class="card__text">Your project is ready. Here's what you can do next:</p>
          </div>
          <div class="rows">
            <div v-for="item in NEXT_STEPS" :key="item.title" class="row-item">
              <span class="icon-tile"><q-icon :name="item.icon" /></span>
              <span class="fill row-item__title">{{ item.title }}</span>
              <code>{{ item.text }}</code>
            </div>
          </div>
        </div>
        <div class="card__footer">
          <a href="https://docs.devicesdk.com" target="_blank" rel="noopener noreferrer">Full documentation</a>
          <q-btn unelevated color="primary" label="Go to Project" @click="goToProject" />
        </div>
      </template>
    </div>

    <div class="text-center q-mt-md">
      <q-btn flat dense label="Skip onboarding" @click="$emit('skip')" />
    </div>
  </div>
</template>

<script setup lang="ts">
import CommandBlock from '@/components/CommandBlock.vue';
import ErrorNote from '@/components/ErrorNote.vue';
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { slugRules } from '@/lib/slugRules';
import { projectService, type Project } from '@/services/api.service';

const emit = defineEmits<{
  skip: [];
  'project-created': [project: Project];
}>();

const router = useRouter();

const SLUG_RULES = slugRules('Project');
const NEXT_STEPS = [
  { title: 'Create a device', text: 'devicesdk init', icon: 'memory' },
  { title: 'Deploy scripts', text: 'devicesdk deploy', icon: 'cloud_upload' },
  { title: 'Flash firmware', text: 'devicesdk flash', icon: 'usb' },
];

const currentStep = ref(1);
const creating = ref(false);
const createError = ref('');
const createdProject = ref<Project | null>(null);

const form = ref({
  projectSlug: '',
  name: '',
  description: '',
});

const onCreateProject = async () => {
  createError.value = '';
  try {
    creating.value = true;
    const project = await projectService.create({
      project_slug: form.value.projectSlug,
      name: form.value.name || undefined,
      description: form.value.description || undefined,
    });
    createdProject.value = project;
    emit('project-created', project);
    currentStep.value = 4;
  } catch (error) {
    console.error('Project creation error:', error);
    createError.value = error instanceof Error ? error.message : 'Failed to create project';
  } finally {
    creating.value = false;
  }
};

const goToProject = () => {
  void router.push(
    createdProject.value
      ? `/projects/${createdProject.value.project_slug}`
      : '/projects',
  );
};
</script>


<style scoped lang="scss">
.onboarding {
  max-width: 600px;
  margin: 24px auto;

  &__progress {
    display: flex;
    gap: 6px;
    margin-bottom: 16px;

    span {
      flex: 1;
      height: 3px;
      border-radius: 99px;
      background: var(--bg-active);

      &.done {
        background: var(--solid);
      }
    }
  }
}
</style>
