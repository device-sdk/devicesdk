<template>
  <section class="section pink">
    <div class="wrap start">
      <h2>You need a board, a USB cable and about 15 minutes</h2>
      <div class="actions">
        <a class="button main" :href="QUICKSTART_URL">Open the quickstart</a>
        <a class="button" :href="DISCORD_URL">Ask on Discord</a>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { DISCORD_URL, QUICKSTART_URL } from "@/config";
</script>

<style scoped>
.start { display: grid; gap: 2rem 4rem; }
h2 { max-width: 18ch; }
@media (min-width: 60rem) {
  .start { grid-template-columns: 1fr auto; align-items: end; }
}
</style>
