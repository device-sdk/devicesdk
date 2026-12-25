<template>
  <div class="command">
    <code class="command__text"><span class="command__prompt" aria-hidden="true">$ </span>{{ command }}</code>
    <q-btn flat round dense :icon="copied ? 'check' : 'content_copy'" aria-label="Copy command" @click="copy" />
  </div>
</template>

<script setup lang="ts">
import { onUnmounted, ref } from 'vue';
import { copyToClipboard } from 'quasar';

const props = defineProps<{ command: string }>();
const copied = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;

async function copy() {
  await copyToClipboard(props.command);
  copied.value = true;
  clearTimeout(timer);
  timer = setTimeout(() => (copied.value = false), 2000);
}

onUnmounted(() => clearTimeout(timer));
</script>

<style scoped lang="scss">
.command {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 40px;
  padding: 3px 4px 3px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-page);

  &__text {
    padding: 0;
    overflow-x: auto;
    border: 0;
    background: none;
    font-size: 13px;
    white-space: nowrap;
  }

  &__prompt {
    color: var(--text-faint);
    user-select: none;
  }
}
</style>
