<template>
  <figure class="code">
    <figcaption v-if="name">{{ name }}</figcaption>
    <pre tabindex="0" :aria-label="name || 'Code'"><code><span
      v-for="(line, index) in lines"
      :key="index"
      class="line"
      :style="{ '--indent': line.indent }"
      v-html="' '.repeat(line.indent) + line.html + '\n'"
    /></code></pre>
  </figure>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { codeLines } from "@/lib/highlight";

const props = defineProps<{ code: string; name?: string; plain?: boolean }>();
const lines = computed(() => codeLines(props.code, props.plain));
</script>

<style>
.code {
  min-width: 0;
  border-radius: 0.75rem;
  background: var(--navy);
  color: #dfe4ff;
  overflow: hidden;
}
.code figcaption {
  padding: 0.9rem 1.25rem 0;
  color: #aeb8f5;
  font: 450 0.875rem / 1.4 var(--mono);
}
.code pre {
  padding: 1rem 1.25rem 1.15rem;
  overflow-x: auto;
  font-size: 0.875rem;
  line-height: 1.65;
}
.code pre:focus-visible {
  outline-offset: -4px;
  outline-color: var(--yellow);
  border-radius: 0.75rem;
}
/* Long lines wrap below their own indentation, not outside the block. */
.code .line {
  display: block;
  padding-left: calc((var(--indent) + 2) * 1ch);
  text-indent: calc((var(--indent) + 2) * -1ch);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.code .keyword {
  color: var(--pink);
}
.code .string {
  color: #a9e3f2;
}
.code .comment {
  color: #aeb8f5;
}
</style>
