<template>
  <div class="demo">
    <div class="house">
      <HouseScene
        :view="view"
        :day="isDay()"
        @cat="walkCat"
        @button="pressButton"
        @fridge="toggleFridge"
        @garage="toggleGarage"
        @server="toggleServer"
      />
      <p class="clock">{{ clock }}</p>
    </div>
    <ScriptPanel :view="view" />
    <div class="ground">
      <p class="status" aria-live="polite">{{ view.status }}</p>
      <div class="controls js-only">
        <button type="button" @click="walkCat">Call the cat</button>
        <button type="button" @click="pressButton">Press the wall button</button>
        <button type="button" @click="toggleFridge">{{ view.fridge ? "Close" : "Open" }} the fridge</button>
        <button type="button" @click="toggleGarage">{{ view.garage ? "Close" : "Open" }} the garage</button>
        <button type="button" @click="toggleDay">Make it {{ isDay() ? "evening" : "noon" }}</button>
        <button type="button" @click="toggleServer">{{ view.online ? "Unplug" : "Plug in" }} the server</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import HouseScene from "./HouseScene.vue";
import ScriptPanel from "./ScriptPanel.vue";
import { useHouse } from "./useHouse";

const { view, isDay, walkCat, pressButton, toggleFridge, toggleGarage, toggleDay, toggleServer } = useHouse();
const two = (value: number) => String(value).padStart(2, "0");
const clock = computed(() => `${two(Math.floor(view.minutes / 60))}:${two(view.minutes % 60)}`);
</script>

<style scoped>
.demo {
  display: grid;
  column-gap: 2.5rem;
}
.house {
  position: relative;
  min-width: 0;
}
.clock {
  position: absolute;
  top: 0;
  left: 0;
  font: 850 clamp(1.25rem, 3vw, 2.25rem) / 1 var(--display);
  font-variant-numeric: tabular-nums;
}
/* The house and the script stand on it. It is as wide as the window. */
.ground {
  grid-column: 1 / -1;
  display: grid;
  gap: 1rem;
  padding-block: 1.1rem 1.5rem;
  background: var(--navy);
  box-shadow: 0 0 0 100vmax var(--navy);
  clip-path: inset(0 -100vmax);
  color: var(--white);
}
.status {
  max-width: none;
  min-height: 1.6em;
  font-weight: 600;
}
.controls {
  display: flex;
  flex-wrap: wrap;
  gap: 0.6rem;
}
.controls button {
  min-height: 2.75rem;
  padding: 0.45rem 1.05rem;
  border: 2px solid var(--white);
  border-radius: 0.6rem;
  background: var(--navy);
  color: var(--white);
  font: 600 1rem / 1.2 var(--text);
  cursor: pointer;
}
.controls button:hover { background: var(--white); color: var(--navy); }
.controls button:active { border-color: var(--yellow); background: var(--yellow); color: var(--navy); }
.controls button:focus-visible { outline-color: var(--yellow); }
.demo :deep(.panel) { height: 27rem; }

@media (min-width: 64rem) {
  .demo { grid-template-columns: minmax(0, 8fr) minmax(0, 5fr); }
  .demo :deep(.panel) { height: auto; }
}
@media (max-width: 63.99rem) {
  .ground { order: 1; }
  .demo :deep(.panel) { order: 2; margin-inline: -1.25rem; border-radius: 0; z-index: 1; border-top: 1px solid #3a4689; }
}
@media (max-width: 40rem) {
  .house { margin-inline: calc(var(--gutter) * -0.75); }
  .clock { left: 0.75rem; }
  .status { min-height: 4.8em; }
  .controls { display: grid; grid-template-columns: 1fr 1fr; }
  .controls button { padding-inline: 0.4rem; }
}
</style>
