<template>
  <div class="wrap legal">
    <nav aria-label="On this page" v-html="page?.tocHtml" />
    <article v-html="page?.html" />
  </div>
</template>

<script setup lang="ts">
import { usePageData } from "@/composables/usePageContent";
import { useSiteHead } from "@/composables/useSiteHead";

const page = usePageData();
useSiteHead(page);
</script>

<style>
.legal {
  display: grid;
  gap: 2rem clamp(2.5rem, 6vw, 6rem);
  padding-block: 3rem var(--section);
}
.legal nav { font-size: 0.9375rem; }
.legal nav li { padding-block: 0.25rem; }
.legal nav a { color: var(--navy); text-decoration: none; }
.legal nav a:hover { text-decoration: underline; }
.legal article > * + * { margin-top: 1.1em; }
.legal article h1 { font-size: var(--h2); }
.legal article h2 { margin-top: 2.25em; font-size: 1.5rem; }
.legal article ul { display: grid; gap: 0.6em; max-width: 62ch; padding-left: 1.25em; list-style: disc; }
@media (min-width: 60rem) {
  .legal { grid-template-columns: 16rem minmax(0, 1fr); }
  .legal nav > ul { position: sticky; top: 2rem; }
}
@media (max-width: 59.99rem) {
  .legal nav { order: 1; display: none; }
}
</style>
