<template>
  <q-page class="page">
    <header class="page-header">
      <div>
        <h1 class="page-title">Gallery</h1>
        <p class="page-subtitle">Ready-made automations, with parts, wiring and a tested script</p>
      </div>
    </header>

    <ErrorNote v-if="error" :retry="load">Couldn't load the gallery: {{ error }}</ErrorNote>
    <div v-else-if="!gallery" class="loading"><q-spinner size="24px" /></div>
    <template v-else>
      <div class="filters">
        <q-input
          v-model="search"
          outlined
          class="fill"
          placeholder="Search automations..."
          aria-label="Search automations"
        >
          <template #prepend><q-icon name="search" /></template>
        </q-input>
        <q-select
          v-model="board"
          :options="boardOptions"
          outlined
          emit-value
          map-options
          aria-label="Board"
          class="filters__board"
        />
      </div>

      <p v-if="!groups.length" class="loading">No automations match your search</p>

      <section v-for="group in groups" :key="group.id" class="section">
        <h2 class="section-title q-mb-md">{{ group.title }}</h2>
        <div class="gallery">
          <router-link
            v-for="example in group.examples"
            :key="example.id"
            :to="{ path: `/gallery/${example.id}`, query: board ? { board } : {} }"
            class="gallery__card"
          >
            <span class="gallery__title">{{ example.title }}</span>
            <span class="text-muted">{{ example.description }}</span>
          </router-link>
        </div>
      </section>
    </template>
  </q-page>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import ErrorNote from '@/components/ErrorNote.vue';
import { BOARD_NAMES } from '@/lib/boards';
import { type ExampleList, exampleService, type FlashDeviceType } from '@/services/api.service';

const gallery = ref<ExampleList | null>(null);
const error = ref<string | null>(null);
const search = ref('');
const board = ref<FlashDeviceType | ''>('');
const boardOptions = [
  { label: 'All boards', value: '' },
  ...Object.entries(BOARD_NAMES).map(([value, label]) => ({ label, value })),
];

const groups = computed(() => {
  if (!gallery.value) return [];
  const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = gallery.value.examples.filter((example) => {
    if (board.value && !example.boards.includes(board.value)) return false;
    const text = `${example.title} ${example.description} ${example.category}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return gallery.value.categories
    .map((category) => ({
      ...category,
      examples: shown.filter((example) => example.category === category.id),
    }))
    .filter((category) => category.examples.length > 0);
});

async function load() {
  error.value = null;
  try {
    gallery.value = await exampleService.list();
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Failed to load the gallery';
  }
}

onMounted(load);
</script>

<style scoped lang="scss">
.filters {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;

  .fill {
    min-width: 220px;
  }

  &__board {
    width: 160px;
  }
}

.gallery {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(280px, 100%), 1fr));
  gap: 16px;

  &__card {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 20px;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--bg);
    transition:
      border-color 0.15s,
      box-shadow 0.15s;

    &:hover {
      border-color: var(--border-strong);
      box-shadow: 0 2px 8px rgb(0 0 0 / 0.04);
    }
  }

  &__title {
    color: var(--text);
    font-weight: 600;
    letter-spacing: -0.01em;
  }
}
</style>
