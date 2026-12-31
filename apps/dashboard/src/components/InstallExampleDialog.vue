<template>
  <q-dialog
    :model-value="modelValue"
    :persistent="installing"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <q-card>
      <DialogHead :title="`Install ${example.title}`" :disable="installing">
        Deploys the script and adds its alerts, Home Assistant entities and panel cards
      </DialogHead>
      <q-form @submit="install">
        <q-card-section class="stack">
          <ErrorNote v-if="error">{{ error }}</ErrorNote>
          <q-select
            v-model="project"
            :options="projectOptions"
            outlined
            emit-value
            map-options
            label="Project"
            :loading="loading"
            :disable="loading"
          />
          <q-input
            v-if="project === NEW"
            v-model="newProject"
            outlined
            label="Project Slug"
            placeholder="e.g., my-home"
            input-class="font-mono"
            :rules="slugRules('Project')"
          />
          <q-select
            v-model="device"
            :options="deviceOptions"
            outlined
            emit-value
            map-options
            label="Device"
            :disable="loading"
          />
          <q-input
            v-if="device === NEW"
            v-model="newDevice"
            outlined
            label="Device Slug"
            input-class="font-mono"
            :rules="[...slugRules('Device'), isFree]"
          />
          <q-select
            :model-value="board"
            :options="boardOptions"
            outlined
            emit-value
            map-options
            label="Board"
            @update:model-value="$emit('update:board', $event)"
          />
          <q-input
            v-for="variable in example.variables"
            :key="variable.key"
            v-model="variables[variable.key]"
            outlined
            :label="variable.key"
            :placeholder="variable.example"
            :hint="saved.has(variable.key) ? 'Already set. Leave empty to keep it' : variable.description"
          />
          <template v-for="link in example.links" :key="link.name">
            <q-select
              v-if="others.length"
              v-model="links[link.name]"
              :options="others"
              outlined
              emit-value
              map-options
              :label="link.description"
              :hint="`A device with ${titles(link.examples)}`"
              :rules="[(slug: string) => Boolean(slug) || 'Choose a device']"
            />
          </template>
          <div v-if="example.links.length && !others.length && !loading" class="note note--amber">
            <q-icon name="warning" />
            <div class="fill">
              This works together with another board. First install {{ needed }} in this project.
            </div>
          </div>
          <div v-if="replaces" class="note note--amber">
            <q-icon name="warning" />
            <div class="fill">This replaces the script and the Home Assistant entities of the device.</div>
          </div>
        </q-card-section>
        <q-card-actions>
          <q-btn v-close-popup flat label="Cancel" :disable="installing" />
          <q-btn unelevated color="primary" label="Install" type="submit" :loading="installing" :disable="loading || (example.links.length > 0 && !others.length)" />
        </q-card-actions>
      </q-form>
    </q-card>
  </q-dialog>
</template>

<script setup lang="ts">
import { useQuasar } from 'quasar';
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import DialogHead from '@/components/DialogHead.vue';
import ErrorNote from '@/components/ErrorNote.vue';
import { BOARD_NAMES, isBoard } from '@/lib/boards';
import { installExample } from '@/lib/installExample';
import { slugRules } from '@/lib/slugRules';
import {
  type Device,
  deviceService,
  envVarService,
  type ExampleDetail,
  type ExampleSummary,
  exampleService,
  type FlashDeviceType,
  type Project,
  projectService,
} from '@/services/api.service';

const props = defineProps<{
  modelValue: boolean;
  example: ExampleDetail;
  board: FlashDeviceType;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: boolean]; 'update:board': [value: FlashDeviceType] }>();

// Not a valid slug, so no project or device has it.
const NEW = '+';

const $q = useQuasar();
const router = useRouter();
const projects = ref<Project[]>([]);
const devices = ref<Device[]>([]);
const saved = ref(new Set<string>());
const project = ref(NEW);
const device = ref(NEW);
const newProject = ref('');
const newDevice = ref('');
const variables = ref<Record<string, string>>({});
const links = ref<Record<string, string>>({});
const examples = ref<ExampleSummary[]>([]);
const loading = ref(false);
const installing = ref(false);
const error = ref<string | null>(null);

const projectOptions = computed(() => [
  ...projects.value.map((p) => ({ value: p.project_slug, label: p.name || p.project_slug })),
  { value: NEW, label: 'New project' },
]);
const deviceOptions = computed(() => [
  { value: NEW, label: 'New device' },
  ...devices.value.map((d) => ({ value: d.device_id, label: d.name || d.device_id })),
]);
const boardOptions = computed(() =>
  props.example.boards.map((value) => ({ value, label: BOARD_NAMES[value] })),
);
const selected = computed(() => devices.value.find((d) => d.device_id === device.value));
const replaces = computed(() => Boolean(selected.value?.current_version_id));
/** The devices that the script can call. */
const others = computed(() => deviceOptions.value.filter(({ value }) => value !== NEW && value !== device.value));
const titles = (ids: string[]) =>
  new Intl.ListFormat('en', { type: 'disjunction' }).format(
    ids.map((id) => examples.value.find((item) => item.id === id)?.title ?? id),
  );
const needed = computed(() => props.example.links.map((link) => titles(link.examples)).join(', and '));
const isFree = (slug: string) =>
  !devices.value.some((d) => d.device_id === slug) || 'This device exists already: choose it above';

async function reset() {
  error.value = null;
  newDevice.value = props.example.id;
  newProject.value = '';
  variables.value = {};
  links.value = {};
  loading.value = true;
  try {
    if (props.example.links.length) ({ examples: examples.value } = await exampleService.list());
    projects.value = (await projectService.getAll()).filter((p) => p.role !== 'view');
    const first = projects.value[0]?.project_slug ?? NEW;
    if (project.value === NEW || !projects.value.some((p) => p.project_slug === project.value)) {
      project.value = first;
    }
    await loadProject();
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Failed to load your projects';
  } finally {
    loading.value = false;
  }
}

async function loadProject() {
  const slug = project.value;
  device.value = NEW;
  devices.value = [];
  saved.value = new Set();
  links.value = {};
  if (slug === NEW) return;
  const [found, vars] = await Promise.all([
    deviceService.getAll(slug),
    props.example.variables.length ? envVarService.list(slug) : [],
  ]);
  if (project.value !== slug) return;
  devices.value = found;
  saved.value = new Set(vars.map((v) => v.key));
  // A device from the gallery has the name of its automation, unless changed.
  links.value = Object.fromEntries(
    props.example.links.map(({ name, examples: ids }) => [
      name,
      found.find((d) => ids.some((id) => d.device_id.startsWith(id)))?.device_id ?? '',
    ]),
  );
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) void reset();
  },
);

watch(project, () => {
  if (loading.value) return;
  loadProject().catch((e: unknown) => {
    error.value = e instanceof Error ? e.message : 'Failed to load the devices';
  });
});

watch(device, (slug) => {
  for (const [name, other] of Object.entries(links.value)) if (other === slug) links.value[name] = '';
});

// A device that connected before knows its board.
watch(selected, (value) => {
  const type = value?.device_type;
  if (isBoard(type) && type !== props.board && props.example.boards.includes(type)) emit('update:board', type);
});

async function install() {
  installing.value = true;
  error.value = null;
  try {
    const type = selected.value?.device_type;
    if (isBoard(type) && !props.example.boards.includes(type)) {
      throw new Error(`This automation does not work on the ${BOARD_NAMES[type]}`);
    }
    if (project.value === NEW) {
      const created = await projectService.create({ project_slug: newProject.value });
      projects.value.push(created);
      loading.value = true; // keeps the choice of the device
      project.value = created.project_slug;
    }
    if (device.value === NEW) {
      const created = await deviceService.create(project.value, {
        device_id: newDevice.value,
        name: props.example.title,
      });
      devices.value.push(created);
      device.value = created.device_id;
    }
    const example = await exampleService.get(props.example.id, props.board, device.value, links.value);
    await installExample(project.value, device.value, example, variables.value);
    $q.notify({ type: 'positive', message: `${example.title} installed` });
    emit('update:modelValue', false);
    await router.push(`/projects/${project.value}/devices/${device.value}`);
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Failed to install';
  } finally {
    installing.value = false;
    loading.value = false;
  }
}
</script>
