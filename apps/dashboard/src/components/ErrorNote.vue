<template>
  <div class="note note--red" role="alert">
    <q-icon name="error" />
    <div class="fill"><slot /></div>
    <q-btn v-if="retry" flat dense label="Retry" @click="retry" />
  </div>
</template>

<script setup lang="ts">
defineProps<{ retry?: (() => unknown) | undefined }>();
</script>
