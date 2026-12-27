<template>
  <q-page class="page">
    <OnboardingWizard
      v-if="showOnboarding"
      @skip="completeOnboarding"
      @project-created="onOnboardingProjectCreated"
    />

    <template v-else>
      <header class="page-header">
        <h1 class="page-title">Projects</h1>
        <q-btn
          unelevated
          color="primary"
          label="Create Project"
          icon="add"
          @click="showCreateDialog = true"
        />
      </header>

      <div v-if="loading && !projects.length" class="loading"><q-spinner size="24px" /></div>

      <div v-else-if="!projects.length" class="card">
        <EmptyState icon="folder" title="No projects yet">
          Create your first project to get started with DeviceSDK
          <template #actions>
            <q-btn unelevated color="primary" label="Create Project" @click="showCreateDialog = true" />
          </template>
        </EmptyState>
      </div>

      <template v-else>
        <q-input
          v-model="searchQuery"
          outlined
          class="q-mb-md"
          placeholder="Search projects..."
          aria-label="Search projects"
        >
          <template #prepend><q-icon name="search" /></template>
        </q-input>

        <p v-if="!filteredProjects.length" class="loading">No projects match your search</p>

        <div class="projects">
          <article v-for="project in filteredProjects" :key="project.id" class="project-card">
            <div class="row no-wrap items-center">
              <span class="icon-tile q-mr-md"><q-icon name="folder" /></span>
              <div class="fill">
                <router-link :to="`/projects/${project.project_slug}`" class="project-card__name ellipsis">
                  {{ project.name || project.project_slug }}
                </router-link>
                <div class="text-muted font-mono ellipsis">{{ project.project_slug }}</div>
              </div>
              <q-btn flat round dense icon="more_vert" aria-label="Project actions" class="project-card__menu">
                <q-menu auto-close anchor="bottom right" self="top right">
                  <q-list style="min-width: 160px">
                    <q-item clickable :to="`/projects/${project.project_slug}/settings`">
                      <q-item-section>Settings</q-item-section>
                    </q-item>
                    <q-item v-if="project.role === 'owner'" clickable class="text-negative" @click="confirmDelete(project)">
                      <q-item-section>Delete</q-item-section>
                    </q-item>
                  </q-list>
                </q-menu>
              </q-btn>
            </div>
            <p class="project-card__text">{{ project.description }}</p>
            <div class="project-card__foot">
              <span>{{ project.device_count === 1 ? '1 device' : `${project.device_count || 0} devices` }}</span>
              <span v-if="project.role === 'owner'">Created {{ relativeTime(project.created_at) }}</span>
              <span v-else class="ellipsis">Shared by {{ project.owner_email }}</span>
            </div>
          </article>
        </div>
      </template>

      <CreateProjectDialog v-model="showCreateDialog" @project-created="fetchProjects" />

      <q-dialog v-model="showDeleteDialog">
        <q-card>
          <q-card-section>
            <h2 class="dialog-title">Delete Project</h2>
          </q-card-section>
          <q-card-section>
            <p>
              This permanently deletes <strong>{{ projectToDelete?.project_slug }}</strong> with all its
              devices and scripts. This action cannot be undone.
            </p>
            <q-input
              v-model="deleteConfirmation"
              outlined
              autofocus
              label="Type the project slug to confirm"
              :placeholder="projectToDelete?.project_slug"
            />
          </q-card-section>
          <q-card-actions>
            <q-btn v-close-popup flat label="Cancel" />
            <q-btn
              unelevated
              label="Delete"
              color="negative"
              :disable="deleteConfirmation !== projectToDelete?.project_slug"
              :loading="deleting"
              @click="deleteProject"
            />
          </q-card-actions>
        </q-card>
      </q-dialog>
    </template>
  </q-page>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { useQuasar } from 'quasar';
import { projectService, userService, type Project } from '@/services/api.service';
import { relativeTime } from '@/lib/time';
import { useAuth } from '@/composables/useAuth';
import CreateProjectDialog from '@/components/CreateProjectDialog.vue';
import EmptyState from '@/components/EmptyState.vue';
import OnboardingWizard from '@/components/OnboardingWizard.vue';

const $q = useQuasar();
const auth = useAuth();
const projects = ref<Project[]>([]);
const loading = ref(true);
const showCreateDialog = ref(false);
const searchQuery = ref('');

const showOnboarding = computed(() => {
  return !loading.value && projects.value.length === 0 && auth.user?.onboarding_completed === 0;
});

const completeOnboarding = async () => {
  await userService.completeOnboarding();
  await auth.fetchUser();
  void fetchProjects();
};

const onOnboardingProjectCreated = async () => {
  await userService.completeOnboarding();
  await auth.fetchUser();
  void fetchProjects();
};

const showDeleteDialog = ref(false);
const projectToDelete = ref<Project | null>(null);
const deleteConfirmation = ref('');
const deleting = ref(false);

const filteredProjects = computed(() => {
  const query = searchQuery.value.trim().toLowerCase();
  return projects.value.filter(
    (p) =>
      !query ||
      p.project_slug.toLowerCase().includes(query) ||
      (p.name && p.name.toLowerCase().includes(query)) ||
      (p.description && p.description.toLowerCase().includes(query))
  );
});

const fetchProjects = async () => {
  try {
    loading.value = true;
    projects.value = await projectService.getAll();
  } catch (error) {
    console.error('Error fetching projects:', error);
    const message = error instanceof Error ? error.message : 'Failed to load projects';
    $q.notify({ type: 'negative', message });
  } finally {
    loading.value = false;
  }
};

const confirmDelete = (project: Project) => {
  projectToDelete.value = project;
  deleteConfirmation.value = '';
  showDeleteDialog.value = true;
};

const deleteProject = async () => {
  if (!projectToDelete.value) return;
  try {
    deleting.value = true;
    await projectService.delete(projectToDelete.value.project_slug);
    $q.notify({
      type: 'positive',
      message: `Project "${projectToDelete.value.project_slug}" deleted`,
    });
    showDeleteDialog.value = false;
    await fetchProjects();
  } catch (error) {
    console.error('Error deleting project:', error);
    const message = error instanceof Error ? error.message : 'Failed to delete project';
    $q.notify({ type: 'negative', message });
  } finally {
    deleting.value = false;
  }
};

onMounted(() => {
  void fetchProjects();
});
</script>


<style scoped lang="scss">
.projects {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(320px, 100%), 1fr));
  gap: 16px;
}

.project-card {
  position: relative;
  display: flex;
  flex-direction: column;
  padding: 20px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--bg);
  transition:
    border-color 0.15s,
    box-shadow 0.15s;

  &:hover {
    border-color: var(--border-strong);
    box-shadow: 0 2px 8px rgb(0 0 0 / 0.04);
  }

  &__name {
    display: block;
    color: var(--text);
    font-weight: 600;
    letter-spacing: -0.01em;

    // The link covers the whole card.
    &::after {
      position: absolute;
      inset: 0;
      border-radius: var(--radius-lg);
      content: '';
    }

    &:focus-visible {
      box-shadow: none;

      &::after {
        box-shadow: var(--ring);
      }
    }
  }

  &__menu {
    z-index: 1;
  }

  &__text {
    display: -webkit-box;
    flex: 1;
    min-height: 40px;
    margin: 16px 0;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
  }

  &__foot {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    color: var(--text-muted);
    font-size: 13px;
  }
}
</style>
