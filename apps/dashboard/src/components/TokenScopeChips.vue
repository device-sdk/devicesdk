<template>
  <div class="scope-chips">
    <span v-for="scope in scopes" :key="scope" class="badge" :class="scopeBadgeClass(scope)">{{ scope }}</span>
    <span v-if="scopes.length === 0" class="text-muted">none</span>
  </div>
</template>

<script setup lang="ts">
import { scopeBadgeClass } from '@/lib/tokenScopes';

withDefaults(defineProps<{ scopes?: string[] }>(), {
  scopes: () => [],
});
</script>

<style scoped lang="scss">
.scope-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
</style>
