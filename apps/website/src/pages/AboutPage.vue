<template>
  <section class="pink top">
    <div class="wrap">
      <h1>A lamp should still work in five years</h1>
      <svg class="lamp" viewBox="0 0 420 420" aria-hidden="true">
        <path class="light" d="M150 214-10 420h440L270 214Z" />
        <path class="cord" d="M210-300v430" />
        <path class="short" d="M210 52v80M180 50h60" />
        <path class="shade" d="M176 128h68l58 88H118Z" />
        <path class="bulb" d="M176 216a34 34 0 0 0 68 0Z" />
      </svg>
    </div>
  </section>

  <section class="section">
    <div class="wrap split">
      <h2>Why DeviceSDK exists</h2>
      <div class="stack">
        <p>
          To program hardware you should not have to learn firmware in C, or rent a cloud that you cannot look inside. If
          you know TypeScript, you can automate a house.
        </p>
        <p>
          So the server is open source and runs on a computer that you own. There is no account with us, no price and no
          limit on messages. The software sends us nothing.
        </p>
      </div>
    </div>
  </section>

  <section class="section pale">
    <div class="wrap split">
      <h2>Boring on purpose</h2>
      <div class="stack">
        <p>
          Home Assistant and ESPHome are excellent, and DeviceSDK works next to them. But they move fast, and what moves
          fast sometimes breaks. That is hard when you look after the house of somebody who is not a developer.
        </p>
        <p>
          Here, a change that breaks your script is a bug. A script that works today should work in five years without
          anybody touching it.
        </p>
        <p>
          Update when a release has something that you want. If not, skip it. When a behaviour really has to change, a
          compatibility flag lets you move when you are ready.
        </p>
      </div>
    </div>
  </section>

  <section id="community" class="section">
    <div class="wrap split">
      <h2>Talk to us</h2>
      <dl class="rows">
        <div>
          <dt><a :href="DISCORD_URL">Discord</a></dt>
          <dd>Get help and show what you built.</dd>
        </div>
        <div>
          <dt><a :href="`${GITHUB_URL}/issues`">GitHub issues</a></dt>
          <dd>Report a bug, ask for a feature or share an idea.</dd>
        </div>
        <div>
          <dt><a :href="TWITTER_URL">X</a></dt>
          <dd>News.</dd>
        </div>
        <div>
          <dt><a href="mailto:hello@devicesdk.com">hello@devicesdk.com</a></dt>
          <dd>Everything else.</dd>
        </div>
      </dl>
    </div>
  </section>

  <StartHere />
</template>

<script setup lang="ts">
import StartHere from "@/components/StartHere.vue";
import { usePageData } from "@/composables/usePageContent";
import { useSiteHead } from "@/composables/useSiteHead";
import { DISCORD_URL, GITHUB_URL, TWITTER_URL } from "@/config";

useSiteHead(usePageData());
</script>

<style scoped>
.top { overflow: hidden; }
.top .wrap { position: relative; padding-block: 2.5rem 5rem; }
.top h1 { position: relative; }
.lamp { position: absolute; right: 4%; bottom: 0; width: 26rem; overflow: visible; }
.light { fill: #ffe493; }
.cord, .short { stroke: var(--navy); stroke-width: 6; }
.short { display: none; }
.shade { fill: var(--blue); }
.bulb { fill: var(--white); }
@media (max-width: 59.99rem) {
  .top .wrap { padding-bottom: 17rem; }
  .lamp { width: 15rem; right: auto; left: calc(50% - 7.5rem); }
  .cord { display: none; }
  .short { display: inline; stroke-width: 8; stroke-linecap: round; }
}
h1 { max-width: 14ch; }
.stack { font-size: 1.1875rem; }
dt { font-weight: 700; }
</style>
