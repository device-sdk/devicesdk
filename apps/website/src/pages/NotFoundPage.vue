<template>
  <section class="pink lost">
    <div class="wrap">
      <svg viewBox="0 0 560 190" aria-hidden="true">
        <path class="wire" d="M-900 120H150c40 0 34-60 70-60s30 44 52 44" />
        <path class="pin" d="M270 104h26" />
        <rect class="body" x="246" y="94" width="30" height="20" rx="4" />
        <rect class="board" x="360" y="30" width="170" height="130" rx="12" />
        <path class="pads" d="M378 50v92" />
        <rect class="chip" x="420" y="62" width="72" height="62" rx="5" />
      </svg>
      <h1>Nothing is connected here</h1>
      <p class="lead">This page does not exist, or it moved.</p>
      <div class="actions">
        <a class="button main" href="/">Go to the home page</a>
        <a class="button" :href="`${DOCS_URL}/`">Open the docs</a>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { useHead } from "@unhead/vue";
import { DOCS_URL } from "@/config";

useHead({ title: "Page not found", meta: [{ name: "robots", content: "noindex" }] });
</script>

<style scoped>
.lost { padding: 2rem 0 var(--section); overflow: hidden; }
svg { width: min(35rem, 100%); overflow: visible; }
h1 { margin-top: 2.5rem; max-width: 12ch; }
.lead { margin-block: 1.25rem 2rem; }
.wire { fill: none; stroke: #c93c68; stroke-width: 9; stroke-linecap: round; }
.pin { stroke: var(--white); stroke-width: 5; }
.body, .chip { fill: var(--navy); }
.board { fill: var(--blue); }
.pads { stroke: var(--yellow); stroke-width: 12; stroke-linecap: round; stroke-dasharray: 0 18.4; }
</style>
