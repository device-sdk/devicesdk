<template>
  <div class="panel">
    <div class="name">
      <span>{{ view.script }}.ts</span>
      <a :href="`${DOCS_URL}/automations/${view.script}/`">Parts and wiring</a>
    </div>
    <pre ref="box" tabindex="0" :aria-label="`${view.script}.ts`"><code><span
      v-for="(line, index) in lines"
      :key="`${view.script}${index}`"
      class="line"
      :class="{ now: index === view.line, done: view.trail.includes(index) }"
      :style="{ '--indent': line.indent }"
      v-html="' '.repeat(line.indent) + line.html + '\n'"
    /></code></pre>
    <ol class="messages" aria-hidden="true">
      <li v-for="message in view.messages" :key="message.id">
        <b>{{ message.from === "board" ? "Board" : "Server" }}</b> {{ message.text }}
      </li>
      <li v-if="view.messages.length === 0">
        {{ view.online ? "The messages appear here." : "The server is off." }}
      </li>
    </ol>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { DOCS_URL } from "@/config";
import { codeLines } from "@/lib/highlight";
import { scripts } from "./scripts";
import type { HouseView } from "./useHouse";

const props = defineProps<{ view: HouseView }>();
const box = ref<HTMLElement>();
const lines = computed(() => codeLines(scripts[props.view.script].source));

// Scrolls the panel, never the page.
watch(() => props.view.line, async (line) => {
  await nextTick();
  const row = box.value?.querySelectorAll<HTMLElement>(".line")[line];
  if (!box.value || !row) return;
  const top = row.offsetTop - box.value.offsetTop;
  const { scrollTop, clientHeight } = box.value;
  if (top > scrollTop + 24 && top + row.offsetHeight < scrollTop + clientHeight - 24) return;
  const smooth = !matchMedia("(prefers-reduced-motion: reduce)").matches;
  box.value.scrollTo({ top: top - clientHeight / 3, behavior: smooth ? "smooth" : "auto" });
});
</script>

<style scoped>
.panel {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  border-radius: 0.75rem 0.75rem 0 0;
  background: var(--navy);
  color: #dfe4ff;
  overflow: hidden;
}
.name {
  display: flex;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.85rem 1.25rem;
  font: 450 0.875rem / 1.4 var(--mono);
}
.name a {
  color: var(--pink);
  font-family: var(--text);
  white-space: nowrap;
}
.name a:hover { color: var(--navy); }
.panel :focus-visible { outline-color: var(--yellow); outline-offset: -4px; }
pre {
  flex: 1 1 0;
  min-height: 0;
  padding-bottom: 1rem;
  overflow: auto;
  font-size: 0.8125rem;
  line-height: 1.6;
  scrollbar-color: #4b57a3 transparent;
}
.line {
  display: block;
  padding-inline: calc(1.25rem + (var(--indent) + 2) * 1ch) 1rem;
  text-indent: calc((var(--indent) + 2) * -1ch);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.line.done { background: #2a3578; }
.line.now { background: var(--yellow); color: var(--navy); }
.line :deep(.keyword) { color: var(--pink); }
.line :deep(.string) { color: #a9e3f2; }
.line :deep(.comment) { color: #aeb8f5; }
.line.now :deep(span) { color: var(--navy); }
.messages {
  height: 6.1rem;
  padding: 0.75rem 1.25rem;
  border-top: 1px solid #3a4689;
  font: 450 0.8125rem / 1.5rem var(--mono);
}
@media (min-width: 64rem) and (max-width: 79.99rem) { .messages { height: 4.6rem; } .messages li:nth-last-child(n + 3) { display: none; } }
.messages li { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.messages b { display: inline-block; min-width: 7ch; color: var(--pink); font-weight: 450; }
</style>
