<template><span hidden /></template>

<script setup lang="ts">
import { onMounted, watch } from 'vue';
import { useDeviceStream } from '@/composables/useDeviceStream';
import type { DeviceFeed } from '@/lib/panelCards';

/** Watches one device for all the cards of the panel. Draws nothing. */
const props = defineProps<{ projectId: string; device: string }>();
const emit = defineEmits<{ update: [feed: DeviceFeed] }>();

const { entityStates, deviceStatus, connect } = useDeviceStream(props.projectId, props.device);

watch([entityStates, deviceStatus], () =>
  emit('update', {
    online: deviceStatus.value.connected,
    values: new Map(
      [...entityStates.value].map(([id, state]) => [id, { value: state.value, at: state.received_at }]),
    ),
  }),
);
onMounted(connect);
</script>
