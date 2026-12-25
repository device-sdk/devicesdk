<template>
  <span class="status" :class="`status--${status}`">
    <span class="status__dot" aria-hidden="true" />
    <span>{{ label || LABELS[status] || status }}</span>
  </span>
</template>

<script setup lang="ts">
defineProps<{ status: string; label?: string }>();

const LABELS: Record<string, string> = { online: 'Online', offline: 'Offline', asleep: 'Asleep' };
</script>

<style scoped lang="scss">
.status {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 400;
  line-height: 20px;
  letter-spacing: 0;
  white-space: nowrap;

  &__dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--border-strong);
  }

  &--online .status__dot {
    background: var(--green);
  }

  &--asleep .status__dot {
    background: var(--blue);
  }
}
</style>
