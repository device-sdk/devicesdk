<template>
  <nav class="side-nav" aria-label="Main">
    <router-link v-if="menu.back" :to="menu.back.to" class="side-nav__back back-btn">
      <q-icon name="chevron_left" size="16px" />
      <span class="ellipsis">{{ menu.back.label }}</span>
    </router-link>

    <div v-for="(group, index) in menu.groups" :key="index" class="side-nav__group">
      <div v-if="group.title" class="side-nav__title">{{ group.title }}</div>
      <router-link
        v-for="item in group.items"
        :key="item.to"
        :to="item.to"
        class="side-nav__item"
        :class="{ 'side-nav__item--active': item.to === current }"
        :aria-current="item.to === current ? 'page' : undefined"
      >
        <q-icon :name="item.icon" size="16px" />
        {{ item.label }}
      </router-link>
    </div>
  </nav>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';

interface NavItem {
  label: string;
  icon: string;
  to: string;
}
interface Menu {
  back?: { label: string; to: string };
  groups: { title?: string; items: NavItem[] }[];
}

const route = useRoute();

const current = computed(() =>
  route.params.exampleId ? '/gallery' : route.path.replace(/\/$/, ''),
);

const HOME: Menu = {
  groups: [
    {
      items: [
        { label: 'Projects', icon: 'folder', to: '/projects' },
        { label: 'Gallery', icon: 'gallery', to: '/gallery' },
        { label: 'API Tokens', icon: 'key', to: '/tokens' },
        { label: 'Settings', icon: 'settings', to: '/account' },
      ],
    },
  ],
};

const projectMenu = (base: string): Menu => ({
  back: { label: 'Projects', to: '/projects' },
  groups: [
    {
      items: [
        { label: 'Overview', icon: 'overview', to: base },
        { label: 'Panel', icon: 'dashboard', to: `${base}/panel` },
        { label: 'Devices', icon: 'memory', to: `${base}/devices` },
        { label: 'Analytics', icon: 'bar_chart', to: `${base}/analytics` },
        { label: 'Firmware', icon: 'system_update_alt', to: `${base}/firmware` },
        { label: 'Environment Variables', icon: 'variables', to: `${base}/env` },
        { label: 'Settings', icon: 'settings', to: `${base}/settings` },
      ],
    },
  ],
});

const deviceMenu = (project: string, projectPath: string, base: string): Menu => ({
  back: { label: project, to: projectPath },
  groups: [
    { items: [{ label: 'Overview', icon: 'overview', to: base }] },
    {
      title: 'Monitor',
      items: [
        { label: 'Logs', icon: 'article', to: `${base}/logs` },
        { label: 'State', icon: 'sensors', to: `${base}/state` },
        { label: 'Metrics', icon: 'bar_chart', to: `${base}/metrics` },
        { label: 'Alerts', icon: 'notifications', to: `${base}/alerts` },
      ],
    },
    {
      title: 'Code',
      items: [
        { label: 'Script', icon: 'code', to: `${base}/script` },
        { label: 'Versions', icon: 'history', to: `${base}/versions` },
      ],
    },
    {
      title: 'Manage',
      items: [
        { label: 'Control', icon: 'tune', to: `${base}/control` },
        { label: 'Storage', icon: 'storage', to: `${base}/storage` },
        { label: 'Settings', icon: 'settings', to: `${base}/settings` },
      ],
    },
  ],
});

const menu = computed(() => {
  const { projectId, deviceId } = route.params as { projectId?: string; deviceId?: string };
  if (!projectId) return HOME;
  const projectPath = `/projects/${projectId}`;
  if (!deviceId) return projectMenu(projectPath);
  return deviceMenu(projectId, projectPath, `${projectPath}/devices/${deviceId}`);
});
</script>

<style scoped lang="scss">
.side-nav {
  flex: 1;
  padding: 8px;
  overflow-y: auto;

  &__group + &__group {
    margin-top: 16px;
  }

  &__title {
    padding: 4px 8px;
    color: var(--text-faint);
    font-size: 12px;
    font-weight: 500;
    line-height: 16px;
  }

  &__item,
  &__back {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 34px;
    padding: 0 8px;
    border-radius: var(--radius);
    color: var(--text-muted);
    font-size: 14px;
    transition:
      background-color 0.1s,
      color 0.1s;

    &:hover {
      background: var(--bg-hover);
      color: var(--text);
    }
  }

  &__back {
    margin-bottom: 8px;
    gap: 6px;
    color: var(--text);
    font-weight: 500;
  }

  &__item--active {
    background: var(--bg-active) !important;
    color: var(--text);
    font-weight: 500;
  }
}
</style>
