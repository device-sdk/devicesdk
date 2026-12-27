<template>
  <!-- Hero -->
  <section class="relative pt-20 pb-12 px-4 sm:px-6 lg:px-8 overflow-hidden">
    <div class="hero-mesh subtle" aria-hidden="true"></div>
    <div class="max-w-4xl mx-auto text-center hero-stack hero-enter">
      <h1 class="text-4xl sm:text-5xl font-bold tracking-tight">
        Ready-made<br/>
        <span class="gradient-pan">automations</span>
      </h1>
      <p class="mt-6 text-lg text-zinc-400 max-w-2xl mx-auto">
        Tested scripts for your home and garden, with a list of parts and the wiring for your board.
      </p>
    </div>
  </section>

  <!-- Filter + Grid -->
  <section class="pb-24 px-4 sm:px-6 lg:px-8">
    <div class="max-w-7xl mx-auto">
      <div class="flex flex-wrap gap-2 justify-center mb-12 fade-up">
        <button
          v-for="item in filters"
          :key="item.id"
          type="button"
          class="px-4 py-1.5 text-sm font-medium rounded-full border transition-colors"
          :class="
            item.id === filter
              ? 'border-emerald-500 text-emerald-400 bg-emerald-500/10'
              : 'border-zinc-800 text-zinc-400 hover:text-zinc-50 hover:border-zinc-600'
          "
          :aria-pressed="item.id === filter"
          @click="filter = item.id"
        >
          {{ item.title }}
        </button>
      </div>

      <div class="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
        <a
          v-for="example in shown"
          :key="example.id"
          :href="`https://docs.devicesdk.com/automations/${example.id}/`"
          class="card card-lift p-5 block"
        >
          <span class="badge badge-emerald">{{ titles[example.category] }}</span>
          <h2 class="font-semibold text-zinc-50 mt-3">{{ example.title }}</h2>
          <p class="text-sm text-zinc-500 mt-1">{{ example.description }}</p>
        </a>
      </div>
    </div>
  </section>

  <!-- CTA -->
  <section class="py-20 px-4 sm:px-6 lg:px-8 border-t border-zinc-800">
    <div class="max-w-3xl mx-auto text-center fade-up">
      <h2 class="text-2xl font-bold tracking-tight">Want the full source?</h2>
      <p class="mt-3 text-zinc-400">Every script is on GitHub, with its test.</p>
      <div class="mt-6 flex flex-col sm:flex-row gap-3 justify-center">
        <a :href="`${GITHUB_URL}/tree/main/examples/gallery`" target="_blank" rel="noopener" class="btn-secondary h-10 px-5 text-sm">
          <svg class="w-4 h-4 mr-2" fill="currentColor" viewBox="0 0 24 24"><path fill-rule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" clip-rule="evenodd"/></svg>
          View on GitHub
        </a>
        <a href="https://docs.devicesdk.com/quickstart/" class="btn-primary h-10 px-5 text-sm">Start building</a>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { GITHUB_URL } from "@/config";
import { usePageData } from "@/composables/usePageContent";
import { useSiteHead } from "@/composables/useSiteHead";
import gallery from "../../../../examples/gallery/gallery.json";

const page = usePageData();
useSiteHead(page);

const titles = Object.fromEntries(gallery.categories.map(({ id, title }) => [id, title]));
const filters = [{ id: "all", title: "All" }, ...gallery.categories];
const filter = ref("all");
const shown = computed(() =>
  gallery.examples.filter(({ category }) => filter.value === "all" || category === filter.value),
);
</script>
