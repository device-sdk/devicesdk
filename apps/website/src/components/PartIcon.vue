<template>
  <svg viewBox="0 0 64 48" aria-hidden="true" v-html="ICONS[id]" />
</template>

<script setup lang="ts">
import type { PartId } from "@/lib/parts";

defineProps<{ id: PartId }>();

// n navy, b blue, w white, p pink, y metal
const ICONS: Record<PartId, string> = {
  board: '<rect class="n" x="4" y="9" width="56" height="30" rx="3"/><path class="yd" d="M9 13.5h47M9 34.5h47"/><rect class="m" x="14" y="18" width="19" height="12" rx="1"/><rect class="m" x="53" y="19" width="9" height="10" rx="1"/>',
  relay: '<rect class="n" x="4" y="8" width="56" height="32" rx="3"/><rect class="b" x="22" y="12" width="24" height="24" rx="2"/><path class="yl" d="M10 14v20"/><rect class="w" x="50" y="13" width="7" height="22" rx="1"/>',
  button: '<path class="yl" d="M16 8v32M48 8v32"/><rect class="n" x="14" y="8" width="36" height="32" rx="4"/><circle class="p" cx="32" cy="24" r="10"/>',
  reed: '<rect class="w o" x="8" y="7" width="48" height="13" rx="4"/><rect class="w o" x="8" y="28" width="48" height="13" rx="4"/><path class="nl" d="M56 13h8"/><circle class="n" cx="15" cy="13.5" r="2"/><circle class="n" cx="49" cy="13.5" r="2"/><circle class="n" cx="15" cy="34.5" r="2"/><circle class="n" cx="49" cy="34.5" r="2"/>',
  pir: '<rect class="b" x="6" y="30" width="52" height="10" rx="2"/><path class="w o" d="M14 30a18 18 0 0 1 36 0Z"/><path class="nl t" d="M32 12v18M22 15l5 15M42 15l-5 15M15 23h34"/>',
  ldr: '<path class="yl" d="M26 30v16M38 30v16"/><circle class="w o" cx="32" cy="20" r="15"/><path class="rl" d="M23 13h15q4 0 4 3.5T38 20H26q-4 0-4 3.5T26 27h15"/>',
  ds18b20: '<path class="nl" d="M2 40c18 0 8-26 26-26"/><rect class="m" x="26" y="8" width="34" height="12" rx="6"/><rect class="n" x="24" y="7" width="9" height="14" rx="2"/>',
  dht22: '<path class="yl" d="M22 38v9M29 38v9M36 38v9M43 38v9"/><rect class="w o" x="14" y="4" width="36" height="35" rx="3"/><path class="nl t" d="M21 13h22M21 20h22M21 27h22"/>',
  bme280: '<rect class="b" x="12" y="6" width="40" height="36" rx="3"/><rect class="m" x="25" y="12" width="14" height="12" rx="1"/><circle class="n" cx="35" cy="16" r="1.5"/><path class="yd" d="M18 35h30"/>',
  co2: '<rect class="n" x="4" y="8" width="56" height="32" rx="2"/><rect class="yf" x="10" y="12" width="44" height="17" rx="2"/><rect class="w" x="22" y="16" width="20" height="9" rx="1"/><path class="yd" d="M10 35h44"/>',
  soil: '<path class="n" d="M20 3h24v14h-3v26l-5 4V19h-8v28l-5-4V17h-3Z"/><rect class="w" x="26" y="1" width="12" height="7" rx="1"/>',
  float: '<path class="nl" d="M22 2v44M44 2v44"/><rect class="w o" x="13" y="24" width="18" height="15" rx="4"/><rect class="w o" x="35" y="8" width="18" height="15" rx="4"/>',
  leak: '<rect class="n" x="4" y="8" width="56" height="32" rx="3"/><path class="ys" d="M12 15h36M16 21h36M12 27h36M16 33h36"/>',
  vibration: '<rect class="b" x="4" y="10" width="56" height="28" rx="3"/><rect class="n" x="34" y="16" width="20" height="16" rx="7"/><rect class="w" x="14" y="17" width="11" height="13" rx="1"/><path class="yl" d="M8 15v18"/>',
  servo: '<rect class="b" x="12" y="18" width="34" height="26" rx="2"/><path class="b" d="M6 24h46v5H6Z"/><rect class="b" x="33" y="12" width="12" height="7"/><path class="w o" d="M36 7l-22-4-2 4 24 5a3 3 0 0 0 0-5Z"/><path class="rl" d="M46 39h16"/>',
  ws2812: '<rect class="w o" x="-6" y="14" width="76" height="20"/><rect class="n" x="6" y="18" width="12" height="12" rx="1"/><rect class="n" x="26" y="18" width="12" height="12" rx="1"/><rect class="n" x="46" y="18" width="12" height="12" rx="1"/><circle class="p" cx="12" cy="24" r="4"/><circle class="yf" cx="32" cy="24" r="4"/><circle class="b" cx="52" cy="24" r="4"/>',
  mosfet: '<rect class="p" x="6" y="8" width="52" height="32" rx="3"/><path class="m" d="M22 12h18v7H22Z"/><rect class="n" x="22" y="18" width="18" height="13" rx="1"/><path class="yl" d="M12 14v20"/><rect class="b" x="46" y="13" width="9" height="22" rx="1"/>',
  meter: '<rect class="w o" x="14" y="3" width="36" height="42" rx="4"/><rect class="n" x="20" y="10" width="24" height="11" rx="1"/><path class="yt" d="M24 15.5h16"/><circle class="p" cx="26" cy="32" r="3.5"/><path class="nl t" d="M34 32h9"/>',
};
</script>

<style>
.n { fill: #16205a; }
.b { fill: #2f49d1; }
.w { fill: #ffffff; }
.p { fill: #ec7f9f; }
.m { fill: #c5cceb; }
.yf { fill: #e8b530; }
.o { stroke: #16205a; stroke-width: 2.5; }
.nl, .yl, .rl, .yd, .ys, .yt { fill: none; stroke-width: 3; stroke-linecap: round; }
.nl { stroke: #16205a; }
.nl.t { stroke-width: 2; }
.rl { stroke: #c93c68; }
.yl, .yd, .ys, .yt { stroke: #e8b530; }
.yd { stroke-width: 4; stroke-dasharray: 0 6; }
.ys { stroke-width: 2; }
</style>
