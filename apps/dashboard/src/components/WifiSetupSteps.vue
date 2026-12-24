<template>
  <ol class="steps">
    <li>{{ intro }}</li>
    <li>
      On your phone, join <strong class="font-mono">{{ network }}</strong> with the password
      <strong class="font-mono">{{ password }}</strong>
    </li>
    <li>The setup page opens by itself; if not, go to <span class="font-mono">http://192.168.4.1</span>.</li>
    <li>Choose the new Wi-Fi and save. The device restarts and connects.</li>
  </ol>
</template>

<script setup lang="ts">
defineProps<{ intro: string; network: string; password: string }>();
</script>

<style scoped>
.steps {
  margin: 0;
  padding-left: 20px;
  line-height: 1.8;
}
</style>
