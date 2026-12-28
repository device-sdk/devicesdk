<template>
  <ul class="boards">
    <li v-for="board in boards" :key="board.id">
      <a :href="`${DOCS_URL}/hardware/${board.id}/`">
        <svg
          :viewBox="`-6 -6 ${board.width + 12} ${board.length + 12}`"
          :style="{ aspectRatio: `${board.width + 12} / ${board.length + 12}` }"
          aria-hidden="true"
        >
          <rect :width="board.width" :height="board.length" rx="5" :fill="board.color" />
          <path
            v-for="x in [6, board.width - 6]"
            :key="x"
            class="pads"
            :d="`M${x} 10V${board.length - 10}`"
            :stroke-dasharray="`0 ${(board.length - 20) / (board.pins - 1)}`"
          />
          <g v-if="board.pico">
            <rect class="usb" :x="board.width / 2 - 9" y="-4" width="18" height="13" rx="2" />
            <rect class="chip" :x="board.width / 2 - 11" y="70" width="22" height="22" rx="2" />
            <rect class="can" :x="board.width / 2 - 15" y="112" width="30" height="26" rx="2" />
            <path class="antenna" :d="`M${board.width / 2 - 11} 156h22l-6 10h-10Z`" />
            <circle class="led" cx="20" cy="22" r="3" />
          </g>
          <g v-else>
            <path class="antenna" :d="`M${board.width / 2 - 23} 6h46v14h-46Z`" />
            <path class="trace" :d="`M${board.width / 2 - 19} 16v-6h8v6h8v-6h8v6h8v-6h6`" />
            <rect class="can" :x="board.width / 2 - 23" y="20" width="46" height="44" rx="2" />
            <rect class="chip" :x="board.width / 2 - 8" :y="board.length - 62" width="16" height="16" rx="1.5" />
            <circle class="led" :cx="board.width / 2 + 17" :cy="board.length - 54" r="3" />
            <rect class="key" x="16" :y="board.length - 26" width="11" height="13" rx="2" />
            <rect class="key" :x="board.width - 27" :y="board.length - 26" width="11" height="13" rx="2" />
            <rect
              v-for="x in board.ports"
              :key="x"
              class="usb"
              :x="board.width / 2 + x - 8"
              :y="board.length - 11"
              width="16"
              height="15"
              rx="2"
            />
          </g>
        </svg>
        <span>{{ board.name }}</span>
      </a>
    </li>
  </ul>
</template>

<script setup lang="ts">
import { DOCS_URL } from "@/config";

const NAVY = "#16205a";
const GREEN = "#1f7a5a";
// About 3.4 units for a millimetre of the usual development board.
const boards = [
  { id: "pico-w", name: "Pico W", width: 71, length: 173, pins: 20, color: GREEN, pico: true, ports: [] },
  { id: "pico-2w", name: "Pico 2 W", width: 71, length: 173, pins: 20, color: GREEN, pico: true, ports: [] },
  { id: "esp32", name: "ESP32", width: 95, length: 186, pins: 19, color: NAVY, pico: false, ports: [0] },
  { id: "esp32-c3", name: "ESP32-C3", width: 86, length: 134, pins: 15, color: NAVY, pico: false, ports: [0] },
  { id: "esp32-c61", name: "ESP32-C61", width: 86, length: 176, pins: 16, color: NAVY, pico: false, ports: [-11, 11] },
  { id: "esp32-s3", name: "ESP32-S3", width: 86, length: 214, pins: 22, color: NAVY, pico: false, ports: [-11, 11] },
];
</script>

<style scoped>
.boards {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: end;
  gap: 2.5rem 1rem;
}
a {
  display: grid;
  justify-items: center;
  gap: 0.9rem;
  color: var(--navy);
  font-weight: 700;
  text-decoration: none;
}
a:hover { background: none; }
a:hover span { background: var(--yellow); }
a:hover .led { fill: var(--yellow); }
span { padding-inline: 0.3em; text-align: center; }
svg { width: 74%; max-width: 7.5rem; }
.pads { fill: none; stroke: #e8b530; stroke-width: 6; stroke-linecap: round; }
.can, .usb { fill: #d5daf0; }
.chip { fill: #070b26; }
.antenna { fill: #070b2699; }
.trace { fill: none; stroke: #e8b530; stroke-width: 2; }
.key { fill: #d5daf0; }
.led { fill: #ffffff; }
@media (min-width: 48rem) {
  .boards { grid-template-columns: repeat(6, minmax(0, 1fr)); }
}
</style>
