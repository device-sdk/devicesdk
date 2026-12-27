<template>
  <section class="card">
    <div class="card__body">
      <h2 class="card__title">People</h2>
      <p class="card__text">
        {{
          isOwner
            ? 'Share this project with other accounts of this server. Only give edit access to people you trust: scripts run on the server.'
            : 'The accounts that can open this project.'
        }}
      </p>

      <q-form v-if="isOwner" class="form-line q-mt-md" @submit="share">
        <q-input v-model.trim="email" outlined type="email" label="Email" autocomplete="off" class="fill" />
        <q-select v-model="role" :options="ROLES" emit-value map-options outlined label="Access" />
        <q-btn unelevated color="primary" label="Share" type="submit" :loading="saving" :disable="!email" />
      </q-form>
      <ErrorNote v-if="error" class="q-mt-md">{{ error }}</ErrorNote>
    </div>

    <div v-for="member in members" :key="member.user_id" class="member">
      <div class="fill">
        <div class="text-weight-medium ellipsis">{{ member.name || member.email }}</div>
        <div class="text-muted ellipsis">{{ member.email }}</div>
      </div>
      <q-select
        v-if="isOwner && member.role !== 'owner'"
        :model-value="member.role"
        :options="ROLES"
        emit-value
        map-options
        outlined
        :aria-label="`Access of ${member.email}`"
        @update:model-value="(next: 'view' | 'edit') => set(member.email, next)"
      />
      <span v-else class="text-muted">{{ LABELS[member.role] }}</span>
      <q-btn
        v-if="isOwner && member.role !== 'owner'"
        flat
        round
        dense
        icon="delete"
        :aria-label="`Remove ${member.email}`"
        @click="remove(member)"
      />
      <q-btn
        v-else-if="member.user_id === auth.user?.id && member.role !== 'owner'"
        outline
        dense
        label="Leave"
        @click="remove(member)"
      />
    </div>
  </section>
</template>

<script setup lang="ts">
import { useQuasar } from 'quasar';
import { onMounted, ref } from 'vue';
import ErrorNote from '@/components/ErrorNote.vue';
import { useAuth } from '@/composables/useAuth';
import { useProjectRole } from '@/composables/useProjectRole';
import { memberService, type ProjectMember } from '@/services/api.service';

const props = defineProps<{ projectId: string }>();
const emit = defineEmits<{ left: [] }>();

const LABELS = { owner: 'Owner', edit: 'Can edit', view: 'Can view' };
const ROLES = [
  { label: LABELS.view, value: 'view' as const },
  { label: LABELS.edit, value: 'edit' as const },
];

const $q = useQuasar();
const auth = useAuth();
const { isOwner } = useProjectRole();

const members = ref<ProjectMember[]>([]);
const email = ref('');
const role = ref<'view' | 'edit'>('view');
const saving = ref(false);
const error = ref<string | null>(null);

const run = async (work: () => Promise<void>) => {
  error.value = null;
  try {
    await work();
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'Request failed';
  }
};

const load = async () => {
  members.value = await memberService.list(props.projectId);
};

const set = (person: string, next: 'view' | 'edit') =>
  run(async () => {
    await memberService.set(props.projectId, person, next);
    await load();
  });

const share = async () => {
  saving.value = true;
  await set(email.value, role.value);
  if (!error.value) email.value = '';
  saving.value = false;
};

const remove = (member: ProjectMember) => {
  const leaving = member.user_id === auth.user?.id;
  $q.dialog({
    title: leaving ? 'Leave this project?' : `Remove ${member.email}?`,
    message: leaving
      ? 'You need the owner to come back.'
      : 'This person can no longer open the project.',
    cancel: true,
    ok: { label: leaving ? 'Leave' : 'Remove', color: 'negative', unelevated: true },
  }).onOk(() => {
    void run(async () => {
      await memberService.remove(props.projectId, member.user_id);
      if (leaving) emit('left');
      else await load();
    });
  });
};

onMounted(() => void run(load));
</script>

<style scoped lang="scss">
.member {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 12px 24px;
  border-top: 1px solid var(--border);
}

.fill {
  min-width: 0;
}
</style>
