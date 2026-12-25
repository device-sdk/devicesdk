<template>
  <div class="login">
    <main class="login__box">
      <img src="/favicon.svg" alt="" width="36" height="36" class="login__logo" />
      <h1 class="login__title">{{ isRegisterMode ? 'Create your account' : 'Sign in to DeviceSDK' }}</h1>
      <p v-if="isRegisterMode" class="login__text">
        {{ firstRun ? 'Set up the first account for this server' : 'Register a new account on this server' }}
      </p>

      <div v-if="sessionExpired" class="note note--amber q-mb-lg">
        <q-icon name="info" />
        Your session has expired. Please sign in again.
      </div>

      <q-form class="login__form" @submit.prevent="handleSubmit">
        <q-input v-if="isRegisterMode" v-model="name" label="Name" outlined autocomplete="name" />
        <q-input
          v-model="email"
          label="Email"
          type="email"
          outlined
          autofocus
          autocomplete="email"
          hide-bottom-space
          :rules="[(v) => !!v || 'Email is required']"
        />
        <q-input
          v-model="password"
          label="Password"
          :type="showPassword ? 'text' : 'password'"
          outlined
          hide-bottom-space
          :autocomplete="isRegisterMode ? 'new-password' : 'current-password'"
          :rules="[
            (v) => !!v || 'Password is required',
            (v) => !isRegisterMode || v.length >= 8 || 'At least 8 characters',
          ]"
        >
          <template #append>
            <q-btn
              flat
              round
              dense
              :icon="showPassword ? 'visibility_off' : 'visibility'"
              :aria-label="showPassword ? 'Hide password' : 'Show password'"
              @click="showPassword = !showPassword"
            />
          </template>
        </q-input>

        <q-btn
          unelevated
          type="submit"
          color="primary"
          class="full-width"
          style="min-height: 44px"
          :loading="loading"
          :label="isRegisterMode ? 'Create account' : 'Sign in'"
        />
      </q-form>

      <p v-if="registrationEnabled || isRegisterMode" class="login__switch">
        <template v-if="isRegisterMode">
          Already have an account?
          <a href="#" @click.prevent="isRegisterMode = false">Sign in</a>
        </template>
        <template v-else>
          New to this server?
          <a href="#" @click.prevent="isRegisterMode = true">Create an account</a>
        </template>
      </p>
    </main>
    <footer class="login__foot">
      <router-link to="/terms">Terms</router-link>
      <a href="https://docs.devicesdk.com" target="_blank" rel="noopener">Docs</a>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { useQuasar } from 'quasar';
import { useAuth } from '@/composables/useAuth';
import { isAllowedRedirectUrl } from '@/lib/redirect';
import { authService } from '@/services/api.service';

const router = useRouter();
const $q = useQuasar();
const auth = useAuth();

const loading = ref(false);
const sessionExpired = ref(new URLSearchParams(window.location.search).has('expired'));
const isRegisterMode = ref(false);
const registrationEnabled = ref(true);
const firstRun = ref(false);
const name = ref('');
const email = ref('');
const password = ref('');
const showPassword = ref(false);

onMounted(async () => {
  if (auth.isAuthenticated) {
    void router.push('/');
  }

  const redirectUri = new URLSearchParams(window.location.search).get('redirect_uri');
  if (redirectUri && isAllowedRedirectUrl(redirectUri)) {
    sessionStorage.setItem('auth_redirect_uri', redirectUri);
  }

  // First run (no accounts yet) jumps straight into registration.
  try {
    const status = await authService.status();
    registrationEnabled.value = status.registration_enabled;
    if (!status.has_users) {
      firstRun.value = true;
      isRegisterMode.value = true;
    }
  } catch {
    // Server unreachable — the sign-in attempt will surface the error.
  }
});

const handleSubmit = async () => {
  loading.value = true;
  try {
    if (isRegisterMode.value) {
      await auth.register(email.value, password.value, name.value || undefined);
    } else {
      await auth.signIn(email.value, password.value);
    }
    const redirectUri = sessionStorage.getItem('auth_redirect_uri');
    sessionStorage.removeItem('auth_redirect_uri');
    if (redirectUri && isAllowedRedirectUrl(redirectUri)) {
      window.location.href = redirectUri;
    } else {
      void router.push('/');
    }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Sign-in failed. Please try again.';
    $q.notify({ type: 'negative', message });
  } finally {
    loading.value = false;
  }
};
</script>


<style scoped lang="scss">
.login {
  display: flex;
  flex-direction: column;
  align-items: center;
  min-height: 100vh;
  padding: 24px;
  background: var(--bg);

  &__box {
    width: 100%;
    max-width: 340px;
    margin: auto;
  }

  &__logo {
    display: block;
    margin: 0 auto 24px;
    border-radius: 8px;
  }

  &__title {
    margin: 0 0 32px;
    font-size: 28px;
    font-weight: 600;
    line-height: 36px;
    letter-spacing: -0.04em;
    text-align: center;
  }

  &__text {
    margin: -24px 0 32px;
    color: var(--text-muted);
    text-align: center;
  }

  &__form {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  &__switch {
    margin: 32px 0 0;
    padding-top: 24px;
    border-top: 1px solid var(--border);
    color: var(--text-muted);
    text-align: center;
  }

  &__foot {
    display: flex;
    gap: 24px;

    a {
      color: var(--text-muted);
      font-size: 13px;
    }
  }
}
</style>
