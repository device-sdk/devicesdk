<template>
  <div class="empty">
    <span class="icon-tile"><q-icon :name="icon" /></span>
    <div class="empty__title">{{ title }}</div>
    <p v-if="$slots.default" class="empty__text"><slot /></p>
    <div v-if="$slots.actions" class="empty__actions"><slot name="actions" /></div>
  </div>
</template>

<script setup lang="ts">
defineProps<{ icon: string; title: string }>();
</script>

<style scoped lang="scss">
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  padding: 56px 24px;
  text-align: center;

  &__title {
    margin-top: 16px;
    font-size: 16px;
    font-weight: 600;
    line-height: 24px;
    letter-spacing: -0.02em;
  }

  &__text {
    max-width: 420px;
    margin: 4px 0 0;
    color: var(--text-muted);
    font-size: 14px;
    line-height: 20px;
    white-space: normal;
  }

  &__actions {
    display: flex;
    gap: 8px;
    margin-top: 20px;
  }
}
</style>
