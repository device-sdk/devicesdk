<template>
  <q-page class="page" :class="{ 'page--narrow': activeTab === 'settings' }">
    <div v-if="loading" class="loading"><q-spinner size="24px" /> Loading project...</div>

    <div v-else-if="loadError" class="card">
      <EmptyState icon="error" title="Couldn't load this project">
        {{ loadError }}
        <template #actions>
          <q-btn outline label="Back to Projects" to="/projects" />
          <q-btn unelevated color="primary" label="Retry" @click="fetchProject" />
        </template>
      </EmptyState>
    </div>

    <template v-else-if="project">
      <template v-if="activeTab === 'overview'">
        <header class="page-header">
          <div>
            <h1 class="page-title">{{ project.name || project.project_slug }}</h1>
            <p class="page-subtitle">{{ project.description || project.project_slug }}</p>
            <p v-if="!isOwner" class="page-subtitle">
              Shared by {{ project.owner_email }}<template v-if="!canEdit">. You can only view it</template>.
            </p>
          </div>
          <q-btn v-if="canEdit" unelevated color="primary" label="Add Device" icon="add" @click="showAddDeviceDialog = true" />
        </header>

        <div class="stats">
          <div class="stat">
            <div class="stat__label">Devices</div>
            <div class="stat__value">{{ project.device_count || 0 }}</div>
          </div>
          <div class="stat">
            <div class="stat__label">Online</div>
            <div class="stat__value">{{ onlineDevices }}</div>
          </div>
          <div class="stat">
            <div class="stat__label">Created</div>
            <div class="stat__value">{{ formatDate(project.created_at) }}</div>
          </div>
        </div>

        <section class="section">
          <div class="toolbar justify-between">
            <h2 class="section-title">Devices</h2>
            <router-link v-if="devices.length > PREVIEW" :to="`/projects/${projectId}/devices`" class="text-muted">
              View all {{ devices.length }}
            </router-link>
          </div>
          <ProjectDevicesTable
            :project-id="projectId"
            :devices="devices.slice(0, PREVIEW)"
            @add="showAddDeviceDialog = true"
          />
        </section>
      </template>

      <template v-else-if="activeTab === 'devices'">
        <header class="page-header">
          <h1 class="page-title">Devices</h1>
          <q-btn v-if="canEdit" unelevated color="primary" label="Add Device" icon="add" @click="showAddDeviceDialog = true" />
        </header>
        <ProjectDevicesTable :project-id="projectId" :devices="devices" @add="showAddDeviceDialog = true" />
      </template>

      <ProjectPanel
        v-else-if="activeTab === 'panel'"
        :project-id="projectId"
        :devices="devices.map((d) => d.device_id)"
      />
      <ProjectMetricsPanel v-else-if="activeTab === 'analytics'" :project-id="projectId" />
      <ProjectFirmwarePanel v-else-if="activeTab === 'firmware'" :project-id="projectId" />
      <EnvVarsPanel v-else-if="activeTab === 'env'" :project-id="projectId" />

      <template v-else>
        <header class="page-header"><h1 class="page-title">Project Settings</h1></header>

        <div class="stack">
          <q-form v-if="canEdit" class="card" @submit="updateProject">
            <div class="card__body stack">
              <div>
                <h2 class="card__title">Project Details</h2>
                <p class="card__text">
                  The slug <code>{{ project.project_slug }}</code> is part of the address and doesn't change.
                </p>
              </div>
              <q-input v-model="editForm.name" outlined label="Project Name" />
              <q-input v-model="editForm.description" outlined label="Description" type="textarea" rows="3" />
            </div>
            <div class="card__footer">
              <q-btn unelevated color="primary" label="Save Changes" type="submit" :loading="saving" />
            </div>
          </q-form>

          <ProjectMembersCard :key="projectId" :project-id="projectId" @left="router.push('/projects')" />

          <div v-if="isOwner" class="card card--danger">
            <div class="card__body">
              <h2 class="card__title">Delete Project</h2>
              <p class="card__text">
                Permanently delete this project and all its devices. This action cannot be undone.
              </p>
            </div>
            <div class="card__footer">
              <q-btn unelevated color="negative" label="Delete Project" @click="showDeleteDialog = true" />
            </div>
          </div>
        </div>
      </template>
    </template>

    <CreateDeviceDialog
      v-model="showAddDeviceDialog"
      :project-id="projectId"
      @device-created="fetchProject"
    />

    <q-dialog v-model="showDeleteDialog">
      <q-card>
        <q-card-section>
          <h2 class="dialog-title">Delete Project</h2>
        </q-card-section>
        <q-card-section>
          <p>
            This permanently deletes the project, its devices and their scripts. Type
            <strong>{{ projectId }}</strong> to confirm.
          </p>
          <q-input v-model="deleteConfirmation" outlined autofocus placeholder="Project slug" />
        </q-card-section>
        <q-card-actions>
          <q-btn v-close-popup flat label="Cancel" />
          <q-btn
            unelevated
            color="negative"
            label="Delete"
            :disable="deleteConfirmation !== projectId"
            :loading="deleting"
            @click="deleteProject"
          />
        </q-card-actions>
      </q-card>
    </q-dialog>
  </q-page>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useQuasar } from 'quasar';
import { projectService, type Project } from '@/services/api.service';
import { provideProjectRole } from '@/composables/useProjectRole';
import { formatDate } from '@/lib/time';
import EmptyState from '@/components/EmptyState.vue';
import ProjectDevicesTable from '@/components/ProjectDevicesTable.vue';
import CreateDeviceDialog from '@/components/CreateDeviceDialog.vue';
import ProjectMetricsPanel from '@/components/metrics/ProjectMetricsPanel.vue';
import ProjectMembersCard from '@/components/ProjectMembersCard.vue';
import ProjectPanel from '@/components/panel/ProjectPanel.vue';
import EnvVarsPanel from '@/components/EnvVarsPanel.vue';
import ProjectFirmwarePanel from '@/components/ProjectFirmwarePanel.vue';

const route = useRoute();
const router = useRouter();
const $q = useQuasar();

const projectId = ref(route.params.projectId as string);
const project = ref<Project | null>(null);
const { canEdit, isOwner } = provideProjectRole(computed(() => project.value?.role));
const loading = ref(true);
const loadError = ref<string | null>(null);
const activeTab = computed(() => (route.params.tab as string) || 'overview');

const saving = ref(false);
const deleting = ref(false);

const showAddDeviceDialog = ref(false);
const showDeleteDialog = ref(false);
const deleteConfirmation = ref('');

const editForm = ref({
  name: '',
  description: '',
});

/** How many devices the overview lists. */
const PREVIEW = 5;
const devices = computed(() => project.value?.devices ?? []);
const onlineDevices = computed(() => devices.value.filter((d) => d.status === 'online').length);

// Cancels an in-flight fetch when the user navigates to another project, so a
// slow earlier response can't overwrite the newer one.
let fetchController: AbortController | null = null;

const fetchProject = async () => {
  fetchController?.abort();
  const controller = new AbortController();
  fetchController = controller;
  try {
    loading.value = !project.value;
    loadError.value = null;
    project.value = await projectService.getById(projectId.value, controller.signal);
    editForm.value = {
      name: project.value.name || '',
      description: project.value.description || '',
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return;
    console.error('Error fetching project:', error);
    loadError.value = error instanceof Error ? error.message : 'Failed to load project';
  } finally {
    if (fetchController === controller) {
      loading.value = false;
      fetchController = null;
    }
  }
};

const updateProject = async () => {
  try {
    saving.value = true;
    await projectService.update(projectId.value, {
      name: editForm.value.name || undefined,
      description: editForm.value.description || undefined,
    });
    $q.notify({ type: 'positive', message: 'Project updated' });
    await fetchProject();
  } catch (error) {
    console.error('Error updating project:', error);
    const message = error instanceof Error ? error.message : 'Failed to update project';
    $q.notify({ type: 'negative', message });
  } finally {
    saving.value = false;
  }
};

const deleteProject = async () => {
  try {
    deleting.value = true;
    await projectService.delete(projectId.value);
    $q.notify({ type: 'positive', message: 'Project deleted' });
    void router.push('/projects');
  } catch (error) {
    console.error('Error deleting project:', error);
    const message = error instanceof Error ? error.message : 'Failed to delete project';
    $q.notify({ type: 'negative', message });
  } finally {
    deleting.value = false;
  }
};

watch(() => route.params.projectId, (newId) => {
  if (newId) {
    projectId.value = newId as string;
    project.value = null;
    void fetchProject();
  }
});

onMounted(() => {
  void fetchProject();
});

onUnmounted(() => {
  fetchController?.abort();
});
</script>

