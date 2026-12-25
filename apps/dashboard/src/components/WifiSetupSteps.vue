<template>
  <ol class="steps">
    <li>{{ intro }}</li>
    <li>
      On your phone, join <code>{{ network }}</code> with the password
      <code>{{ password }}</code>
    </li>
    <li>The setup page opens by itself; if not, go to <code>http://192.168.4.1</code>.</li>
    <li>Choose the new Wi-Fi and save. The device restarts and connects.</li>
  </ol>
</template>

<script setup lang="ts">
defineProps<{ intro: string; network: string; password: string }>();
</script>
