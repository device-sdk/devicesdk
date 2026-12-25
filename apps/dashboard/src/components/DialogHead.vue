<template>
  <q-card-section class="dialog-head">
    <div>
      <h2 class="dialog-title">{{ title }}</h2>
      <p v-if="$slots.default" class="section-text"><slot /></p>
    </div>
    <slot name="close">
      <q-btn v-close-popup flat round dense icon="close" aria-label="Close" :disable="disable" />
    </slot>
  </q-card-section>
</template>

<script setup lang="ts">
defineProps<{ title: string; disable?: boolean }>();
</script>
