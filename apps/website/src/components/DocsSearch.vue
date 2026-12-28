<template>
  <button type="button" class="search" :aria-busy="loading" @click="open">
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path d="M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM15.5 15.5 21 21" />
    </svg>
    <span>{{ failed ? "Search failed" : "Search" }}</span>
  </button>
</template>

<script setup lang="ts">
import { ref } from "vue";

// The search of Cloudflare AI Search. Nothing of it loads, and nothing is sent,
// before somebody opens the search.
const API = "https://b055c14c-4193-411f-ace0-f26c753376ee.search.ai.cloudflare.com";
const TAG = "search-modal-snippet";

const loading = ref(false);
const failed = ref(false);

function load(): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.type = "module";
    script.src = `${API}/assets/v0.0.36/search-snippet.es.js`;
    script.integrity = "sha384-tCbxswEr96GUJpbehTSqs88zk8IooboBlMfdQJmGvUiNLfq4eDwumEFyuHh7Onw1";
    script.crossOrigin = "anonymous";
    script.onload = () => resolve();
    script.onerror = reject;
    document.head.append(script);
  });
}

async function open() {
  if (loading.value) return;
  loading.value = true;
  failed.value = false;
  try {
    if (!customElements.get(TAG)) {
      await load();
      await customElements.whenDefined(TAG);
    }
    let modal = document.querySelector<HTMLElement & { open(): void }>(TAG);
    if (!modal) {
      modal = document.createElement(TAG) as HTMLElement & { open(): void };
      for (const [name, value] of Object.entries({
        "api-url": API,
        placeholder: "Search the docs",
        shortcut: "k",
        "use-meta-key": "true",
        "show-url": "true",
        "show-date": "false",
      })) modal.setAttribute(name, value);
      document.body.append(modal);
      await new Promise((done) => requestAnimationFrame(done));
    }
    modal.open();
  } catch {
    failed.value = true;
  } finally {
    loading.value = false;
  }
}
</script>

<style>
.search {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  min-height: 2.75rem;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: 600 1rem / 1.2 var(--text);
  cursor: pointer;
}
.search:hover span { text-decoration: underline; text-underline-offset: 0.3em; text-decoration-thickness: 2px; }
.search[aria-busy="true"] { opacity: 0.6; cursor: progress; }
.search path { fill: none; stroke: currentColor; stroke-width: 2.5; stroke-linecap: round; }
search-modal-snippet {
  --search-snippet-primary-color: #2f49d1;
  --search-snippet-primary-hover: #16205a;
  --search-snippet-background: #ffffff;
  --search-snippet-surface: #ffffff;
  --search-snippet-text-color: #16205a;
  --search-snippet-text-secondary: #47508a;
  --search-snippet-text-description: #47508a;
  --search-snippet-hover-background: #fdeff3;
  --search-snippet-font-family: "Recursive Text", sans-serif;
}
</style>
