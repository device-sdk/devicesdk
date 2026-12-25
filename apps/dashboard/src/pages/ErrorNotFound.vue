<template>
  <main class="not-found">
    <div class="not-found__text">
      <h1>404</h1>
      <h2>This page could not be found.</h2>
    </div>
    <q-btn outline label="Back to Projects" @click="goBackToApp" />
  </main>
</template>

<script setup lang="ts">
import { useRouter } from 'vue-router';
import { useAuth } from '@/composables/useAuth';

const router = useRouter();
const auth = useAuth();

// Authenticated users land on their projects; everyone else goes to sign in.
function goBackToApp() {
  void router.push(auth.isAuthenticated ? '/projects' : '/login');
}
</script>


<style scoped lang="scss">
.not-found {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 32px;
  min-height: 100vh;
  padding: 24px;
  background: var(--bg);

  &__text {
    display: flex;
    align-items: center;
  }

  h1 {
    margin: 0 20px 0 0;
    padding-right: 23px;
    border-right: 1px solid var(--border-strong);
    font-size: 24px;
    font-weight: 500;
    line-height: 49px;
    letter-spacing: 0;
  }

  h2 {
    margin: 0;
    font-size: 14px;
    font-weight: 400;
    line-height: 28px;
    letter-spacing: 0;
  }
}
</style>
