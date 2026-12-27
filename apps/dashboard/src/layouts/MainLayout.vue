<template>
  <q-layout view="lHh Lpr lFf">
    <a href="#main-content" class="skip-link">Skip to main content</a>

    <q-header class="topbar">
      <q-btn
        v-if="$q.screen.lt.md"
        flat
        round
        dense
        icon="menu"
        aria-label="Toggle navigation menu"
        @click="drawerOpen = !drawerOpen"
      />
      <q-breadcrumbs separator="/" class="fill">
        <q-breadcrumbs-el v-for="crumb in crumbs" :key="crumb.to" :label="crumb.label" :to="crumb.to" />
      </q-breadcrumbs>
      <q-btn
        flat
        dense
        label="Docs"
        href="https://docs.devicesdk.com"
        target="_blank"
        rel="noopener"
        class="topbar__docs"
      />
    </q-header>

    <q-drawer v-model="drawerOpen" show-if-above :width="240" class="sidebar">
      <router-link to="/projects" class="sidebar__brand">
        <img src="/favicon.svg" alt="" width="22" height="22" />
        DeviceSDK
      </router-link>

      <SideNav />

      <div class="sidebar__user">
        <button type="button" class="user-btn" aria-label="Account menu">
          <UserAvatar :user="auth.user" />
          <span class="fill ellipsis">{{ auth.user?.name || auth.user?.email }}</span>
          <q-icon name="unfold_more" size="14px" class="text-muted" />

          <q-menu anchor="top left" self="bottom left" :offset="[0, 8]" style="width: 240px">
            <div class="user-menu__head">
              <div class="ellipsis text-weight-medium">{{ auth.user?.name || 'User' }}</div>
              <div class="ellipsis text-muted">{{ auth.user?.email }}</div>
            </div>
            <q-separator />
            <div class="user-menu__theme">Theme <ThemeSwitch /></div>
            <q-separator />
            <q-list>
              <q-item v-close-popup clickable to="/account">
                <q-item-section>Account settings</q-item-section>
              </q-item>
              <q-item v-close-popup clickable class="text-negative" @click="auth.signOut()">
                <q-item-section>Sign out</q-item-section>
              </q-item>
            </q-list>
          </q-menu>
        </button>
      </div>
    </q-drawer>

    <q-page-container id="main-content">
      <div v-if="showBetaBanner" class="beta">
        <div class="fill">
          DeviceSDK is in open beta. Report issues via
          <a href="mailto:support@devicesdk.com">support@devicesdk.com</a>,
          <a href="https://github.com/device-sdk" target="_blank" rel="noopener">GitHub</a>, or
          <a href="https://discord.gg/WuNhbXGsBy" target="_blank" rel="noopener">Discord</a>.
        </div>
        <q-btn flat round dense icon="close" aria-label="Dismiss" @click="dismissBetaBanner" />
      </div>
      <router-view />
    </q-page-container>
  </q-layout>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import SideNav from '@/components/SideNav.vue';
import ThemeSwitch from '@/components/ThemeSwitch.vue';
import UserAvatar from '@/components/UserAvatar.vue';
import { useAuth } from '@/composables/useAuth';

const auth = useAuth();
const route = useRoute();
const drawerOpen = ref(false);

const crumbs = computed(() => {
  const { projectId, deviceId } = route.params as { projectId?: string; deviceId?: string };
  if (route.params.exampleId) return [{ label: 'Gallery', to: '/gallery' }];
  if (!projectId) return [{ label: String(route.meta.title), to: route.path }];
  const project = `/projects/${projectId}`;
  return [
    { label: 'Projects', to: '/projects' },
    { label: projectId, to: project },
    ...(deviceId ? [{ label: deviceId, to: `${project}/devices/${deviceId}` }] : []),
  ];
});

// Versioned key: bump the suffix to re-surface the banner to everyone after a
// material change to its content, instead of it staying dismissed forever.
const BETA_BANNER_KEY = 'devicesdk-beta-banner-dismissed-v1';
const showBetaBanner = ref(!localStorage.getItem(BETA_BANNER_KEY));

function dismissBetaBanner() {
  showBetaBanner.value = false;
  localStorage.setItem(BETA_BANNER_KEY, 'true');
}
</script>

<style scoped lang="scss">
.skip-link {
  position: absolute;
  top: 0;
  left: -9999px;
  z-index: 10000;
  padding: 8px 16px;
  border-radius: var(--radius);
  background: var(--solid);
  color: var(--on-solid);
  font-weight: 500;

  &:focus {
    top: 8px;
    left: 8px;
  }
}

.topbar {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 52px;
  padding: 0 24px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-page);
  color: var(--text);

  @media (max-width: 599px) {
    padding: 0 12px;
  }

  :deep(.q-breadcrumbs > div) {
    flex-wrap: nowrap;
    white-space: nowrap;
    overflow: hidden;
  }

  &__docs {
    margin-right: -8px;
  }
}

:deep(.sidebar) {
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--border);
}

.sidebar__brand {
  display: flex;
  flex: none;
  align-items: center;
  gap: 10px;
  height: 52px;
  padding: 0 16px;
  color: var(--text);
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.02em;

  img {
    border-radius: 4px;
  }
}

.sidebar__user {
  flex: none;
  padding: 8px;
  border-top: 1px solid var(--border);
}

.user-btn {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 40px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--radius);
  background: none;
  color: var(--text);
  font: 500 14px/20px var(--font-sans);
  text-align: left;
  cursor: pointer;

  &:hover {
    background: var(--bg-hover);
  }
}

.user-menu__head {
  padding: 8px 10px;
  font-size: 14px;
}

.user-menu__theme {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 6px 4px 10px;
}

.beta {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 16px 4px 24px;
  border-bottom: 1px solid var(--border);
  background: var(--bg);
  color: var(--text-muted);
  font-size: 13px;

  a {
    color: var(--text);
  }
}
</style>
