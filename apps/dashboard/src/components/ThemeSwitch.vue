<template>
  <div class="theme-switch" role="radiogroup" aria-label="Theme">
    <button
      v-for="option in THEMES"
      :key="option.value"
      type="button"
      role="radio"
      :aria-checked="theme === option.value"
      :aria-label="option.label"
      @click="choose(option.value)"
    >
      <q-icon :name="option.icon" size="14px" />
      <span v-if="labels">{{ option.label }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { THEMES, applyTheme, savedTheme, type Theme } from '@/lib/theme';
import { ref } from 'vue';

defineProps<{ labels?: boolean }>();
const theme = ref(savedTheme());

function choose(value: Theme) {
  theme.value = value;
  applyTheme(value);
}
</script>

<style scoped lang="scss">
.theme-switch {
  display: inline-flex;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: 99px;

  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-width: 26px;
    height: 26px;
    padding: 0 6px;
    border: 0;
    border-radius: 99px;
    background: none;
    color: var(--text-muted);
    font: 500 13px/20px var(--font-sans);
    cursor: pointer;

    &:has(span) {
      padding: 0 12px;
    }

    &:hover {
      color: var(--text);
    }

    &[aria-checked='true'] {
      background: var(--bg-active);
      color: var(--text);
    }
  }
}
</style>
