<template>
  <div class="scope-chips">
    <q-chip
      v-for="scope in scopes"
      :key="scope"
      dense
      square
      :color="scopeChipColor(scope)"
      text-color="white"
      class="scope-chip"
    >
      {{ scope }}
    </q-chip>
    <span v-if="scopes.length === 0" class="text-grey-6">none</span>
  </div>
</template>

<script setup lang="ts">
import { scopeChipColor } from '@/lib/tokenScopes';

withDefaults(defineProps<{ scopes?: string[] }>(), {
  scopes: () => [],
});
</script>

<style scoped lang="scss">
.scope-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
}

.scope-chips .scope-chip {
  font-size: 0.75rem;
}
</style>
