<template>
  <svg
    class="scene"
    :class="{ day, 'server-off': !view.online }"
    viewBox="0 30 960 560"
    role="img"
    aria-label="A house cut open. In the attic, a small server on a shelf. Below it a living room with a lamp, a kitchen with a fridge, a hall with a cat, and a garage. Each room has a board."
  >
    <!-- Sun and moon -->
    <circle class="sun" cx="800" cy="120" r="46" />
    <path class="moon" d="M822 78a46 46 0 1 0 22 62 38 38 0 0 1-22-62Z" />

    <g class="tree">
      <rect x="37" y="500" width="10" height="92" />
      <circle cx="42" cy="470" r="38" />
      <circle cx="22" cy="500" r="24" />
      <circle cx="62" cy="504" r="22" />
    </g>

    <!-- Shell -->
    <rect class="chimney" x="486" y="82" width="44" height="90" />
    <path class="roof" d="M350 40 78 226v14h544v-14Z" />
    <path class="attic" d="M350 72 128 224h444Z" />
    <rect class="shell" x="90" y="224" width="520" height="366" />
    <path class="roof" d="M604 392h286v20H604Z" />
    <rect class="shell" x="604" y="412" width="272" height="178" />

    <!-- Attic: the server on a shelf -->
    <g class="attic-things">
      <rect x="196" y="196" width="52" height="28" />
      <rect x="208" y="176" width="34" height="20" />
      <path d="M476 224v-24l14-10 14 10v24Z" />
    </g>
    <g class="shelf">
      <rect x="296" y="186" width="124" height="7" />
      <path d="M310 193v14l14-14ZM406 193v14l-14-14Z" />
    </g>
    <path class="cable" :d="view.online ? 'M394 172C424 172 424 210 446 210' : 'M394 172C424 172 412 218 424 221'" />
    <rect class="socket" x="446" y="200" width="16" height="20" rx="3" />
    <rect class="plug" :x="view.online ? 440 : 422" :y="view.online ? 205 : 216" width="11" height="10" rx="2" />
    <g class="target" @click="$emit('server')">
      <rect class="server" x="312" y="146" width="82" height="40" rx="6" />
      <path class="vents" d="M324 158h22M324 166h22M324 174h22" />
      <circle class="led" cx="380" cy="160" r="4.5" />
      <circle class="led" cx="366" cy="160" r="4.5" />
    </g>

    <!-- Living room -->
    <g class="room" :class="{ lit: view.living }">
      <rect class="wall" x="102" y="236" width="256" height="166" />
      <path v-show="view.living" class="beam" d="M216 296 128 402h176Z" />
      <rect class="c" x="126" y="256" width="46" height="36" />
      <path class="b" d="m126 292 16-20 12 12 8-8 10 16Z" />
      <rect class="a" x="126" y="338" width="138" height="42" rx="10" />
      <rect class="a2" x="116" y="354" width="24" height="40" rx="8" />
      <rect class="a2" x="250" y="354" width="24" height="40" rx="8" />
      <rect class="a2" x="138" y="362" width="114" height="20" rx="5" />
      <rect class="b" x="148" y="342" width="30" height="24" rx="6" transform="rotate(-9 163 354)" />
      <path class="c" d="M128 394h8v8h-8ZM254 394h8v8h-8Z" />
      <path class="cord" d="M216 236v38" />
      <path class="shade" d="M200 274h32l12 22h-56Z" />
      <circle class="bulb" cx="216" cy="298" r="8" />
      <path class="wire red" d="M306 262C286 246 246 250 218 240" />
      <path class="wire" d="M320 278v42" />
      <g class="target" @click="$emit('button')">
        <rect class="switch" x="307" y="320" width="26" height="32" rx="5" />
        <circle class="knob" :class="{ pressed: view.pressed }" cx="320" cy="336" r="7.5" />
      </g>
      <use href="#board" x="302" y="250" />
    </g>

    <!-- Kitchen: the light comes from the fridge -->
    <g class="room" :class="{ cool: view.fridge }">
      <rect class="wall" x="370" y="236" width="228" height="166" />
      <path v-show="view.fridge" class="beam" d="M534 300 392 402h142Z" />
      <rect class="c" x="386" y="290" width="106" height="8" />
      <path class="b" d="M394 290v-18h14v18ZM412 290v-26h10v26Z" />
      <path class="a" d="M436 290c-8 0-10-16-2-16h16c8 0 6 16-2 16Z" />
      <path class="d" d="M466 290v-14h16v14Z" />
      <rect class="a" x="382" y="350" width="130" height="52" />
      <rect class="d" x="378" y="342" width="138" height="9" />
      <path class="line" d="M425 352v50M469 352v50" />
      <path class="tap" d="M402 342v-18q0-7 7-7t7 7v3" />
      <path class="b" d="M470 342v-13h24v13ZM476 329v-5h12v5Z" />
      <rect class="fridge-in" x="532" y="292" width="54" height="110" rx="5" />
      <path class="fridge-things" d="M538 322h42M538 350h42M538 376h42" />
      <path class="b" d="M543 322v-14h9v14ZM562 350v-9h14v9ZM544 376v-16h8v16Z" />
      <g class="target" @click="$emit('fridge')">
        <g class="fridge-door" :class="{ open: view.fridge }">
          <rect class="fridge" x="532" y="292" width="54" height="110" rx="5" />
          <path class="fridge-line" d="M532 330h54M540 306v14M540 342v26" />
        </g>
      </g>
      <path class="wire" d="M566 276c18 0 24 6 22 18" />
      <rect class="sensor" x="582" y="292" width="8" height="16" rx="2" />
      <use href="#board" x="532" y="264" />
    </g>

    <!-- Hall -->
    <g class="room" :class="{ lit: view.hall }">
      <rect class="wall" x="102" y="414" width="496" height="176" />
      <path v-show="view.hall" class="beam" d="M350 456 218 590h264Z" />
      <rect class="c" x="122" y="462" width="70" height="128" rx="3" />
      <rect class="a" x="129" y="469" width="56" height="121" />
      <rect class="d" x="140" y="480" width="34" height="34" />
      <circle class="b" cx="178" cy="536" r="4" />
      <rect class="c" x="222" y="470" width="78" height="6" />
      <path class="b" d="M232 476h18l5 46h-28Z" />
      <path class="a" d="M268 476h15l7 34h-29Z" />
      <rect class="c" x="398" y="540" width="92" height="7" />
      <path class="line" d="M406 547v43M482 547v43" />
      <rect class="d" x="418" y="462" width="50" height="60" rx="25" />
      <path class="b" d="M428 540v-12h18v12Z" />
      <path class="leaf" d="M437 528c-16-4-16-18-14-24 8 2 14 10 14 24 0-16 8-22 15-24 2 10-3 22-15 24Z" />
      <rect class="b" x="212" y="586" width="262" height="4" />
      <path class="cord" d="M350 414v22" />
      <path class="shade" d="M330 436h40l8 20h-56Z" />
      <circle class="bulb" cx="350" cy="457" r="8" />
      <path class="wire red" d="M544 440c-40-20-140-14-192-20" />
      <path class="wire" d="M574 452c14 4 16 14 10 22" />
      <path v-show="view.walking" class="sees" d="M580 482 236 584h330Z" />
      <circle class="pir" cx="582" cy="482" r="9" />
      <use href="#board" x="542" y="428" />
      <g class="target cat" :class="[view.cat, { walking: view.walking }]" @click="$emit('cat')">
        <g class="cat-body">
          <path class="tail" d="M-30-22c-16-2-20-16-13-27" />
          <path class="leg one" d="M-24-18v17" />
          <path class="leg two" d="M-15-18v17" />
          <path class="leg two" d="M13-18v17" />
          <path class="leg one" d="M22-18v17" />
          <rect x="-34" y="-36" width="62" height="23" rx="11.5" />
          <path d="M14-34c0-10 2-13 3-22l9 7h9l9-7c1 9 2 12 2 20 0 10-7 15-16 15S14-26 14-34Z" />
          <circle class="eye" cx="28" cy="-38" r="2.1" />
          <circle class="eye" cx="38" cy="-38" r="2.1" />
        </g>
      </g>
    </g>

    <!-- Garage -->
    <g class="room front">
      <rect class="opening" x="636" y="452" width="208" height="138" />
      <g class="car">
        <path class="car-top" d="M684 516 700 476h80l16 40Z" />
        <path class="car-glass" d="M695 512 707 483h66l12 29Z" />
        <rect class="car-body" x="668" y="512" width="144" height="52" rx="12" />
        <rect class="tyre" x="680" y="556" width="24" height="34" rx="5" />
        <rect class="tyre" x="776" y="556" width="24" height="34" rx="5" />
        <circle class="lamp" cx="692" cy="536" r="9" />
        <circle class="lamp" cx="788" cy="536" r="9" />
        <rect class="tyre" x="716" y="532" width="48" height="10" rx="5" />
      </g>
      <svg x="636" y="452" width="208" height="138" viewBox="0 0 208 138">
        <g class="target" @click="$emit('garage')">
          <g class="shutter" :class="{ open: view.garage }">
            <rect width="208" height="138" />
            <path d="M0 34.5h208M0 69h208M0 103.5h208" />
            <rect class="handle" x="90" y="116" width="28" height="6" rx="3" />
          </g>
        </g>
      </svg>
      <path class="wire" d="M692 432c-36-4-50 6-50 20" />
      <path class="wire red" d="M724 432c14-4 20 0 28 2" />
      <rect class="motor" x="752" y="424" width="52" height="20" rx="4" />
      <path class="rail" d="M762 444v8M794 444v8" />
      <rect class="sensor" x="637" y="452" width="9" height="16" rx="2" />
      <use href="#board" x="688" y="421" />
    </g>

    <defs>
      <g id="board">
        <rect class="pcb" width="36" height="22" rx="3" />
        <path class="pins" d="M4 3.5h28M4 18.5h28" />
        <rect class="can" x="9" y="7" width="13" height="8" rx="1" />
        <rect class="usb" x="31" y="7.5" width="7" height="7" rx="1.5" />
      </g>
    </defs>

    <!-- Messages between a board and the server -->
    <g v-if="view.packet" :key="`${view.packet.device}${view.packet.from}${count}`">
      <path class="route" :d="route" />
      <circle class="packet" r="8" :style="{ offsetPath: `path('${route}')` }" :class="view.packet.from" />
    </g>

    <!-- The message of the alert -->
    <g v-if="view.phone" class="phone">
      <rect x="640" y="196" width="292" height="78" rx="14" />
      <circle cx="668" cy="235" r="11" />
      <text x="692" y="229" class="phone-title">Device value alert</text>
      <text x="692" y="252">{{ view.phone }}</text>
    </g>
  </svg>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { HouseView } from "./useHouse";

const props = defineProps<{ view: HouseView; day: boolean }>();
defineEmits<{ cat: []; button: []; fridge: []; garage: []; server: [] }>();

const routes = {
  "motion-light": "M560 428C540 300 420 330 356 188",
  "light-switch": "M320 250C330 220 344 214 350 188",
  "door-alert": "M548 264C530 200 440 230 366 188",
  "garage-door": "M706 420C690 220 470 250 380 188",
};
const route = computed(() => (props.view.packet ? routes[props.view.packet.device] : ""));

// A new element for each message, so that its animation starts again.
const count = ref(0);
watch(() => props.view.packet, () => { count.value++; });
</script>

<style scoped>
.scene {
  --night: #1f2c7d;
  width: 100%;
  height: auto;
  overflow: visible;
}
.scene * {
  transition: fill 0.25s, stroke 0.25s;
}

.tree rect { fill: var(--navy); }
.tree circle { fill: #d9809c; }
.day .tree circle { fill: #e795ae; }
.sun { fill: var(--yellow); opacity: 0; }
.moon { fill: var(--white); }
.day .sun { opacity: 1; }
.day .moon { opacity: 0; }

.shell { fill: var(--white); }
.roof { fill: var(--blue); }
.chimney { fill: #d9809c; }
.attic { fill: #fbdbe5; }
.attic-things * { fill: #eda3ba; }
.shelf * { fill: var(--navy); }
.server { fill: var(--navy); }
.vents { stroke: #6474d8; stroke-width: 3; stroke-linecap: round; }
.led { fill: var(--yellow); }
.server-off .led { fill: #4b57a3; }
.cable { fill: none; stroke: var(--navy); stroke-width: 4; stroke-linecap: round; }
.socket { fill: var(--white); }
.plug { fill: var(--navy); }

.room {
  --wall: var(--night);
  --a: #3141a6;
  --a2: #3a4bb6;
  --b: #5262cf;
  --c: #141d55;
  --d: #6c7ae0;
}
.day .room {
  --wall: #fdeff3;
  --a: #7f90ee;
  --a2: #6d80ea;
  --b: #eda3ba;
  --c: #5a66ab;
  --d: #ffffff;
}
.room.lit,
.day .room.lit {
  --wall: #ffe493;
  --a: #2f49d1;
  --a2: #4059dd;
  --b: #ec7f9f;
  --c: #16205a;
  --d: #ffffff;
}
.room.cool {
  --wall: #2c3b9b;
  --a: #4457c6;
  --b: #ec7f9f;
  --d: #dfe4ff;
}
.day .room.cool { --wall: #fdeff3; }
.wall { fill: var(--wall); }
.a { fill: var(--a); }
.a2 { fill: var(--a2); }
.b { fill: var(--b); }
.c { fill: var(--c); }
.d { fill: var(--d); }
.line { stroke: var(--c); stroke-width: 3; }
.leaf { fill: var(--a); }
.tap { fill: none; stroke: var(--d); stroke-width: 4; stroke-linecap: round; }
.cord { stroke: var(--c); stroke-width: 3; }
.shade { fill: var(--b); }
.bulb { fill: var(--c); }
.lit .bulb { fill: var(--white); }
.beam { fill: #fff3c4; }
.cool .beam { fill: #dfe4ff; opacity: 0.35; }
.sees { fill: var(--pink); opacity: 0.28; }

.wire { fill: none; stroke: var(--white); stroke-width: 2.5; stroke-linecap: round; }
.wire.red { stroke: #ec7f9f; }
.day .wire, .lit .wire, .front .wire { stroke: var(--navy); }
.day .wire.red, .lit .wire.red, .front .wire.red { stroke: #c93c68; }
.sensor, .switch { fill: var(--white); stroke: var(--navy); stroke-width: 2; }
.pir { fill: var(--white); stroke: var(--navy); stroke-width: 2; }
.knob { fill: var(--pink); stroke: var(--navy); stroke-width: 2; }
.knob.pressed { fill: var(--yellow); }

.pcb { fill: var(--blue); stroke: var(--white); stroke-width: 1.5; }
.pins { stroke: var(--yellow); stroke-width: 2; stroke-dasharray: 2 2; }
.can, .usb { fill: #dfe4ff; }

.fridge { fill: var(--d); }
.fridge-in { fill: #f4f6ff; }
.fridge-things { stroke: #aeb8f5; stroke-width: 3; }
.fridge-line { stroke: var(--c); stroke-width: 3; stroke-linecap: round; fill: none; }
.fridge-door { transform-origin: 586px 0; transition: transform 0.35s; }
.fridge-door.open { transform: scaleX(0.14); }

.cat { fill: var(--white); transform: translate(236px, 588px); }
.cat.right { transform: translate(516px, 588px); }
.cat.walking { transition: transform 2.6s linear; }
.cat.left .cat-body { transform: scaleX(-1); }
.cat.right .cat-body { transform: none; }
.cat:not(.walking).left .cat-body { transform: none; }
.cat:not(.walking).right .cat-body { transform: scaleX(-1); }
.day .cat, .lit .cat { fill: var(--navy); }
.eye { fill: var(--navy); }
.day .eye, .lit .eye { fill: var(--yellow); }
.leg, .tail { fill: none; stroke: var(--white); stroke-width: 7; stroke-linecap: round; }
.tail { stroke-width: 6; }
.day .leg, .lit .leg, .day .tail, .lit .tail { stroke: var(--navy); }
.leg { transform-box: fill-box; transform-origin: 50% 0; }
.walking .leg.one { animation: step 0.36s infinite alternate ease-in-out; }
.walking .leg.two { animation: step 0.36s infinite alternate-reverse ease-in-out; }
@keyframes step {
  from { transform: rotate(-24deg); }
  to { transform: rotate(24deg); }
}

.motor { fill: #ec7f9f; stroke: var(--navy); stroke-width: 2; }
.rail { stroke: var(--navy); stroke-width: 3; }
.opening { fill: #101848; }
.shutter { fill: #dfe4ff; transition: transform 1.4s ease-in-out; }
.shutter path { stroke: #aeb8f5; stroke-width: 3; }
.shutter .handle { fill: var(--navy); }
.shutter.open { transform: translateY(-88%); }
.car-body, .car-top { fill: #ec7f9f; }
.car-glass { fill: #dfe4ff; }
.tyre { fill: #070b26; }
.lamp { fill: var(--white); }

.route { fill: none; stroke: var(--navy); stroke-width: 2.5; stroke-dasharray: 2 7; stroke-linecap: round; }
.packet { fill: var(--yellow); stroke: var(--navy); stroke-width: 3; animation: travel 0.42s ease-in-out both; }
.packet.server { animation-direction: reverse; }
@keyframes travel {
  from { offset-distance: 0%; }
  to { offset-distance: 100%; }
}

.phone rect { fill: var(--white); }
.phone circle { fill: var(--blue); }
.phone text { fill: var(--navy); font: 400 17px var(--text); }
.phone .phone-title { font-weight: 700; }

.js .target { cursor: pointer; }
</style>
