<template>
  <span class="avatar" :style="{ width: `${size}px`, height: `${size}px`, fontSize: `${size * 0.45}px` }">
    <img v-if="user?.picture" :src="user.picture" alt="" />
    <template v-else>{{ initial }}</template>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { User } from '@/services/api.service';

const props = withDefaults(defineProps<{ user: User | null; size?: number }>(), { size: 24 });
const initial = computed(() => (props.user?.name || props.user?.email || '?').charAt(0).toUpperCase());
</script>
