<template>
  <q-page class="page page--narrow">
    <header class="page-header"><h1 class="page-title">Settings</h1></header>

    <div class="stack">
      <section v-if="user" class="card">
        <div class="card__body profile">
          <UserAvatar :user="user" :size="56" />
          <div class="fill">
            <h2 class="card__title">{{ user.name || 'User' }}</h2>
            <p class="card__text">{{ user.email }}</p>
          </div>
          <span class="badge" :class="user.verified_email ? 'badge--green' : 'badge--amber'">
            {{ user.verified_email ? 'Verified' : 'Not Verified' }}
          </span>
        </div>
        <div class="card__footer">Member since {{ formatDate(user.created_at) }}</div>
      </section>

      <section class="card card__body appearance">
        <div class="fill">
          <h2 class="card__title">Appearance</h2>
          <p class="card__text">Saved in this browser.</p>
        </div>
        <ThemeSwitch labels />
      </section>

      <section v-if="user" class="card">
        <div class="card__body">
          <h2 class="card__title">Usage and limits</h2>
        </div>
        <div v-for="item in usage" :key="item.label" class="usage">
          <span class="fill">{{ item.label }}</span>
          <q-linear-progress
            v-if="item.used !== undefined"
            :value="item.max > 0 ? item.used / item.max : 0"
            rounded
            size="6px"
            class="usage__bar"
            :class="{ 'text-negative': item.used >= item.max }"
          />
          <span class="usage__value">
            <template v-if="item.used !== undefined">{{ item.used }} / </template>{{ item.max }}
          </span>
        </div>
      </section>

      <ServerBackupsCard v-if="user?.server?.is_owner" />

      <q-form class="card" @submit.prevent="changePassword">
        <div class="card__body stack">
          <h2 class="card__title">Change Password</h2>
          <q-input
            v-model="currentPassword"
            type="password"
            outlined
            label="Current password"
            autocomplete="current-password"
            hide-bottom-space
            :rules="[(v: string) => !!v || 'Current password is required']"
          />
          <q-input
            v-model="newPassword"
            type="password"
            outlined
            label="New password"
            autocomplete="new-password"
            hint="At least 8 characters"
            hide-bottom-space
            :rules="[(v: string) => v.length >= 8 || 'Use at least 8 characters']"
          />
          <q-input
            v-model="confirmPassword"
            type="password"
            outlined
            label="Confirm new password"
            autocomplete="new-password"
            hide-bottom-space
            :rules="[(v: string) => v === newPassword || 'Passwords do not match']"
          />
        </div>
        <div class="card__footer">
          <span>Other sessions are signed out. API and CLI tokens stay valid.</span>
          <q-btn
            type="submit"
            color="primary"
            label="Update Password"
            :loading="changingPassword"
            :disable="!canChangePassword"
            unelevated
          />
        </div>
      </q-form>

      <section class="card card--danger">
        <div class="card__body">
          <h2 class="card__title">Delete Account</h2>
          <p class="card__text">
            Permanently delete your account and all data. This action cannot be undone.
          </p>
        </div>
        <div class="card__footer">
          <q-btn unelevated color="negative" label="Delete Account" @click="showDeleteDialog = true" />
        </div>
      </section>
    </div>

    <q-dialog v-model="showDeleteDialog">
      <q-card>
        <q-card-section><h2 class="dialog-title">Delete Account</h2></q-card-section>
        <q-card-section class="stack">
          <div>
            Are you sure you want to delete your account? All your projects, devices, and data are
            deleted immediately. This action cannot be undone.
          </div>
          <q-input v-model="deleteConfirmation" outlined label="Type DELETE to confirm" placeholder="DELETE" />
          <q-input
            v-model="deletePassword"
            type="password"
            outlined
            label="Password"
            placeholder="Enter your password"
            autocomplete="current-password"
          />
        </q-card-section>
        <q-card-actions>
          <q-btn v-close-popup flat label="Cancel" />
          <q-btn
            unelevated
            color="negative"
            label="Delete Account"
            :disable="deleteConfirmation !== 'DELETE' || !deletePassword"
            :loading="deleting"
            @click="deleteAccount"
          />
        </q-card-actions>
      </q-card>
    </q-dialog>
  </q-page>
</template>

<script setup lang="ts">
import ServerBackupsCard from '@/components/ServerBackupsCard.vue';
import ThemeSwitch from '@/components/ThemeSwitch.vue';
import UserAvatar from '@/components/UserAvatar.vue';
import { ref, computed } from 'vue';
import { useQuasar } from 'quasar';
import { useAuth } from '@/composables/useAuth';
import { ApiError } from '@/lib/api';
import { authService, userService } from '@/services/api.service';
import { formatDate } from '@/lib/time';

const $q = useQuasar();
const auth = useAuth();
const user = auth.user;

const showDeleteDialog = ref(false);
const deleteConfirmation = ref('');
const deletePassword = ref('');
const deleting = ref(false);

const currentPassword = ref('');
const newPassword = ref('');
const confirmPassword = ref('');
const changingPassword = ref(false);

// A 401 from these endpoints is either a wrong password (the server's exact
// message) or a dead session; never present an expired session as a wrong
// password.
function passwordActionError(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.status === 401) {
    if (/password is incorrect/i.test(error.message)) return error.message;
    return 'Your session expired. Sign in again and retry.';
  }
  return error instanceof Error ? error.message : fallback;
}

const canChangePassword = computed(
  () =>
    currentPassword.value.length > 0 &&
    newPassword.value.length >= 8 &&
    newPassword.value === confirmPassword.value &&
    newPassword.value !== currentPassword.value,
);

const changePassword = async () => {
  if (!canChangePassword.value) return;
  try {
    changingPassword.value = true;
    await authService.changePassword(currentPassword.value, newPassword.value);
    currentPassword.value = '';
    newPassword.value = '';
    confirmPassword.value = '';
    $q.notify({
      type: 'positive',
      message:
        'Password updated. Other sessions were signed out; API and CLI tokens remain valid - review them on the API Tokens page.',
      timeout: 8000,
    });
  } catch (error) {
    const message = passwordActionError(
      error,
      'Failed to update the password. Please try again.',
    );
    $q.notify({
      type: 'negative',
      message,
    });
  } finally {
    changingPassword.value = false;
  }
};

const usage = computed(() => {
  if (!user) return [];
  const { limits, usage: used } = user;
  return [
    { label: 'Projects', used: used.projects, max: limits.max_projects },
    { label: 'API Tokens', used: used.api_tokens, max: limits.max_api_tokens },
    { label: 'Devices per project', max: limits.max_devices_per_project },
    { label: 'Script versions per device', max: limits.max_script_versions_per_device },
    { label: 'Environment variables per project', max: limits.max_env_vars_per_project },
  ];
});

const deleteAccount = async () => {
  try {
    deleting.value = true;
    await userService.deleteAccount(deletePassword.value);
    $q.notify({
      type: 'warning',
      message: 'Account and all its data deleted.',
      timeout: 5000,
    });
    showDeleteDialog.value = false;
    deleteConfirmation.value = '';
    deletePassword.value = '';
    await auth.signOut();
  } catch (error) {
    const message = passwordActionError(
      error,
      'Failed to delete account. Please try again.',
    );
    $q.notify({
      type: 'negative',
      message,
    });
  } finally {
    deleting.value = false;
  }
};
</script>


<style scoped lang="scss">
.profile,
.appearance {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 16px;
}

.appearance .fill {
  min-width: 160px;
}

.usage {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 12px 24px;
  border-top: 1px solid var(--border);

  &__bar {
    width: 120px;
  }

  &__value {
    min-width: 72px;
    color: var(--text-muted);
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
}
</style>
