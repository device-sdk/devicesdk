<template>
  <section class="pink top">
    <div class="wrap">
      <h1>What is in your drawer?</h1>
      <p class="lead">
        Pick the parts that you have and see what you can build tonight. All {{ gallery.examples.length }} automations
        come with the wiring for your board and a tested script.
      </p>
      <fieldset class="drawers js-only">
        <legend class="hidden">Parts that you have</legend>
        <label v-for="part in PARTS" :key="part.id">
          <input v-model="owned" type="checkbox" :value="part.id">
          <span class="drawer">
            <PartIcon :id="part.id" />
            <span>{{ part.name }}</span>
          </span>
        </label>
      </fieldset>
    </div>
  </section>

  <section class="section">
    <div class="wrap">
      <div aria-live="polite">
        <p v-if="owned.length" class="count">
          {{ summary }} <button type="button" @click="owned = []">Show all</button>
        </p>
      </div>
      <div v-for="group in groups" :key="group.title" class="group">
        <h2>{{ group.title }}</h2>
        <ul class="list">
          <li v-for="example in group.examples" :key="example.id">
            <h3><a :href="`${DOCS_URL}/automations/${example.id}/`">{{ example.title }}</a></h3>
            <p>{{ example.description }}</p>
            <p class="parts">{{ example.parts.join(", ") || "Only the board" }}</p>
          </li>
        </ul>
      </div>
    </div>
  </section>

  <section class="section pale">
    <div class="wrap split">
      <h2>Install one, or copy it</h2>
      <div class="stack">
        <p>
          In the dashboard, open Gallery and choose an automation. It puts in the pins of your board and your time zone,
          and adds the alerts, the Home Assistant entities and the cards for your panel.
        </p>
        <p>
          With the CLI, copy the script into your project and change what you want. The scripts and their tests are
          <a :href="`${GITHUB_URL}/tree/main/examples/gallery`">on GitHub</a>.
        </p>
      </div>
    </div>
  </section>

  <StartHere />
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import PartIcon from "@/components/PartIcon.vue";
import StartHere from "@/components/StartHere.vue";
import { usePageData } from "@/composables/usePageContent";
import { useSiteHead } from "@/composables/useSiteHead";
import { DOCS_URL, GITHUB_URL } from "@/config";
import { type Example, gallery, missing, needs, PARTS, type PartId } from "@/lib/parts";

useSiteHead(usePageData());

const owned = ref<PartId[]>([]);

interface Group {
  title: string;
  examples: Example[];
}

const byCategory: Group[] = gallery.categories.map(({ id, title }) => ({
  title,
  examples: gallery.examples.filter(({ category }) => category === id),
}));

const ready = computed(() => gallery.examples.filter((example) => missing(example, owned.value) === 0));
// Only what uses something that you have, or everything would be here.
const almost = computed(() =>
  gallery.examples.filter((example) => missing(example, owned.value) === 1 && needs(example).length > 1),
);

const groups = computed<Group[]>(() => {
  if (owned.value.length === 0) return byCategory;
  return [
    { title: "You can build these", examples: ready.value },
    { title: "One more part", examples: almost.value },
  ].filter(({ examples }) => examples.length > 0);
});

const summary = computed(() => `You can build ${ready.value.length} of ${gallery.examples.length} automations.`);
</script>

<style scoped>
.top { padding: 2.5rem 0 4rem; }
.top .lead { margin-top: 1.25rem; max-width: 54ch; }

/* A cabinet of small drawers. */
.drawers {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.5rem;
  min-width: 0;
  margin: 2.5rem 0 0;
  padding: 0.75rem;
  border: 0;
  border-radius: 0.9rem;
  background: var(--navy);
}
.hidden, .drawers input {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  overflow: hidden;
  clip-path: inset(50%);
}
.drawers label { position: relative; display: grid; }
.drawer {
  display: grid;
  grid-template-rows: 1fr auto;
  justify-items: center;
  gap: 0.6rem;
  min-height: 8.25rem;
  padding: 1rem 0.6rem 0.75rem;
  border-radius: 0.4rem;
  background: var(--pale);
  font-size: 0.9375rem;
  font-weight: 600;
  line-height: 1.2;
  text-align: center;
  cursor: pointer;
}
.drawer svg { width: 4.25rem; align-self: center; }
.drawer > span { display: grid; align-items: center; min-height: 2.4em; }
.drawers label:hover .drawer { background: var(--white); }
.drawers input:checked + .drawer { background: var(--yellow); }
.drawers input:focus-visible + .drawer { outline: 3px solid var(--white); outline-offset: -6px; }

.count { margin-bottom: 1.5rem; font-size: 1.25rem; font-weight: 700; }
.count button {
  min-height: 2.75rem;
  padding: 0 0.5rem;
  border: 0;
  background: none;
  color: var(--blue);
  font: inherit;
  text-decoration: underline;
  text-underline-offset: 0.2em;
  cursor: pointer;
}
.group + .group { margin-top: 4rem; }
.list { display: grid; gap: 2.25rem 3rem; margin-top: 1.75rem; }
.list p { margin-top: 0.4rem; max-width: 44ch; }
.list .parts { color: var(--soft); font-size: 0.9375rem; line-height: 1.45; }
@media (min-width: 40rem) { .list { grid-template-columns: 1fr 1fr; } }
@media (min-width: 64rem) { .list { grid-template-columns: repeat(3, 1fr); } }
@media (max-width: 39.99rem) {
  .drawers { gap: 0.35rem; padding: 0.5rem; margin-inline: -0.5rem; }
  .drawer { min-height: 6.75rem; padding: 0.7rem 0.3rem 0.5rem; font-size: 0.8125rem; }
  .drawer svg { width: 3.5rem; }
}
@media (min-width: 60rem) { .drawers { grid-template-columns: repeat(6, minmax(0, 1fr)); } }
</style>
