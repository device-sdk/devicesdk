<template>
  <header class="site-header">
    <div class="wrap bar">
      <a href="/" class="brand">
        <img src="/logo.svg" alt="" width="40" height="40">
        DeviceSDK
      </a>
      <nav class="wide" aria-label="Main">
        <a v-for="item in MAIN_MENU" :key="item.url" :href="item.url" :aria-current="current(item.url)">{{ item.name }}</a>
        <DocsSearch class="js-only" />
        <a class="button main" :href="QUICKSTART_URL">Quickstart</a>
      </nav>
      <details class="narrow">
        <summary>Menu</summary>
        <nav aria-label="Main">
          <a v-for="item in MAIN_MENU" :key="item.url" :href="item.url" :aria-current="current(item.url)">{{ item.name }}</a>
          <DocsSearch class="js-only" />
          <a class="button main" :href="QUICKSTART_URL">Quickstart</a>
        </nav>
      </details>
    </div>
  </header>
</template>

<script setup lang="ts">
import { useRoute } from "vue-router";
import DocsSearch from "@/components/DocsSearch.vue";
import { MAIN_MENU, QUICKSTART_URL } from "@/config";

const route = useRoute();
const current = (url: string) => (route.path === url ? "page" : undefined);
</script>

<style scoped>
.site-header {
  background: var(--pink);
}
.bar {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 5rem;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 0.7rem;
  color: var(--navy);
  font: 850 1.5rem / 1 var(--display);
  letter-spacing: -0.02em;
  text-decoration: none;
}
.brand:hover { background: none; }
nav a:not(.button) {
  color: var(--navy);
  font-weight: 600;
  text-decoration: none;
}
nav a:not(.button):hover,
nav a[aria-current] {
  background: none;
  text-decoration: underline;
  text-decoration-thickness: 2px;
  text-underline-offset: 0.35em;
}
.wide {
  display: none;
  align-items: center;
  gap: 1.75rem;
}
.wide .button { min-height: 2.75rem; padding-block: 0.4rem; font-size: 1rem; }

summary {
  padding: 0.65rem 1rem;
  border: 2px solid var(--navy);
  border-radius: 0.6rem;
  font-weight: 700;
  line-height: 1.2;
  list-style: none;
  cursor: pointer;
}
summary::-webkit-details-marker { display: none; }
details[open] summary { background: var(--navy); color: var(--white); }
.narrow nav {
  position: absolute;
  z-index: 5;
  inset: 100% 0 auto;
  display: grid;
  gap: 0.35rem;
  padding: 1rem var(--gutter) 1.75rem;
  background: var(--pink);
  border-bottom: 2px solid var(--navy);
}
.narrow nav a:not(.button),
.narrow nav .search { padding-block: 0.55rem; font-size: 1.25rem; font-weight: 600; }
.narrow .button { margin-top: 0.75rem; }

@media (min-width: 60rem) {
  .wide { display: flex; }
  .narrow { display: none; }
}
</style>
