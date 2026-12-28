<template>
  <footer>
    <div class="wrap columns">
      <a href="/" class="brand">DeviceSDK</a>
      <ul v-for="(menu, index) in FOOTER_MENU" :key="index">
        <li v-for="item in menu" :key="item.url"><a :href="item.url">{{ item.name }}</a></li>
      </ul>
    </div>
    <div class="wrap">
      <p>
        Free and open source under the
        <a :href="`${GITHUB_URL}/blob/main/LICENSE`">AGPL-3.0</a>. This site has no trackers.
      </p>
    </div>
  </footer>
</template>

<script setup lang="ts">
import { FOOTER_MENU, GITHUB_URL } from "@/config";
</script>

<style scoped>
footer {
  padding-block: 4rem 3rem;
  background: var(--navy);
  color: #dfe4ff;
}
.columns {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 2.5rem;
  margin-bottom: 3.5rem;
}
.brand {
  grid-column: 1 / -1;
  justify-self: start;
  font: 850 2rem / 1 var(--display);
  letter-spacing: -0.02em;
}
a { color: var(--white); }
li a, .brand { text-decoration: none; }
li a { display: inline-block; padding-block: 0.3rem; }
a:hover { color: var(--navy); }
footer :focus-visible { outline-color: var(--yellow); }
@media (min-width: 48rem) {
  .columns { grid-template-columns: 2fr 1fr 1fr 1fr; }
  .brand { grid-column: auto; }
}
</style>
