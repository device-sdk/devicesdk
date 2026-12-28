<template>
  <section class="pink top">
    <div class="wrap">
      <h1>The script lives on your server, not on the board</h1>
      <p class="lead">The board only knows how to connect and follow commands. Everything that you want to change is TypeScript on a computer that you own.</p>
      <div class="where">
        <div>
          <svg viewBox="0 0 120 64" aria-hidden="true">
            <rect class="blue" x="2" y="8" width="112" height="48" rx="6" />
            <path class="pads" d="M12 16h92M12 48h92" />
            <rect class="metal" x="20" y="23" width="38" height="18" rx="2" />
            <rect class="metal" x="104" y="24" width="16" height="16" rx="2" />
          </svg>
          <h2>On the board</h2>
          <p>A ready-made firmware. It connects, reads pins and sets pins. You flash it once, and later updates can go over Wi-Fi.</p>
        </div>
        <p class="link"><span>Wi-Fi, encrypted</span></p>
        <div class="server">
          <svg viewBox="0 0 120 64" aria-hidden="true">
            <rect class="metal" x="2" y="12" width="96" height="44" rx="7" />
            <path class="vents" d="M16 25h34M16 34h34M16 43h34" />
            <circle class="on" cx="68" cy="34" r="6" />
            <circle class="on" cx="84" cy="34" r="6" />
          </svg>
          <h2>On your server</h2>
          <p>Your scripts, each in a thread of its own. The history, the logs, the dashboard and the API. One container, one folder of data.</p>
        </div>
        <p class="link"><span>Browser, CLI or API</span></p>
        <div>
          <svg viewBox="0 0 120 64" aria-hidden="true">
            <rect class="navy" x="16" y="4" width="80" height="48" rx="5" />
            <path class="code" d="M28 17h22M36 27h34M36 37h20M28 45h8" />
            <path class="navy" d="M2 52h108l-6 9H8Z" />
          </svg>
          <h2>On your computer</h2>
          <p>Your code, in Git if you like. You deploy it with the CLI, the editor in the dashboard or an AI agent.</p>
        </div>
      </div>
    </div>
  </section>

  <section class="section">
    <div class="wrap split">
      <div>
        <h2>A device is a class</h2>
        <dl class="rows hooks">
          <div v-for="hook in hooks" :key="hook.code">
            <dt><code>{{ hook.code }}</code></dt>
            <dd>{{ hook.text }}</dd>
          </div>
        </dl>
        <p><a :href="`${DOCS_URL}/concepts/device-api/`">Every command that a script can send</a></p>
      </div>
      <CodeBlock name="lamp.ts" :code="lamp" />
    </div>
  </section>

  <section class="section pale">
    <div class="wrap split">
      <div class="stack">
        <h2>Test it before you wire it</h2>
        <p>
          A scenario says what the board sends and what the script must do. <code>devicesdk test</code> runs it in your
          terminal with the same engine as the server, and moves the clock, so a night takes no time.
        </p>
        <p>
          To play with a script by hand, <code>devicesdk dev</code> opens a page with a virtual board and reloads when you
          save.
        </p>
        <p><a :href="`${DOCS_URL}/guides/testing/`">Testing without hardware</a></p>
      </div>
      <CodeBlock name="door-alert.scenario.json" :code="scenario" />
    </div>
  </section>

  <section class="section">
    <div class="wrap split">
      <div class="stack">
        <h2>No CLI needed</h2>
        <p>
          The dashboard flashes an ESP32 from Chrome or Edge, prepares the file for a Pico, and installs a ready-made
          automation with the pins of your board already in the script.
        </p>
        <p>Share a project with the other accounts of your server, to look or to edit.</p>
        <p><a :href="`${DOCS_URL}/quickstart/#without-the-cli-use-only-the-dashboard`">Start with only the dashboard</a></p>
      </div>
      <img
        class="shot"
        src="/images/dashboard-gallery.webp"
        width="1920"
        height="1200"
        loading="lazy"
        alt="The garage door automation in the gallery of the dashboard, with its parts, the pins for a Pico W, the script and a button to install it."
      >
    </div>
  </section>

  <section class="section pale">
    <div class="wrap split">
      <h2>It does the boring parts</h2>
      <dl class="rows">
        <div v-for="item in included" :key="item.name">
          <dt><a :href="`${DOCS_URL}${item.url}`">{{ item.name }}</a></dt>
          <dd>{{ item.text }}</dd>
        </div>
      </dl>
    </div>
  </section>

  <section class="section">
    <div class="wrap split">
      <h2>It works with what you have</h2>
      <dl class="rows">
        <div v-for="item in others" :key="item.name">
          <dt><a :href="item.url.startsWith('/api') ? item.url : `${DOCS_URL}${item.url}`">{{ item.name }}</a></dt>
          <dd>{{ item.text }}</dd>
        </div>
      </dl>
    </div>
  </section>

  <StartHere />
</template>

<script setup lang="ts">
import CodeBlock from "@/components/CodeBlock.vue";
import StartHere from "@/components/StartHere.vue";
import { usePageData } from "@/composables/usePageContent";
import { useSiteHead } from "@/composables/useSiteHead";
import { DOCS_URL } from "@/config";
import lamp from "@/samples/lamp.ts?raw";
import doorScenario from "../../../../examples/gallery/tests/door-alert.scenario.json";

useSiteHead(usePageData());

// The first two steps of the real file.
const scenario = JSON.stringify({ ...doorScenario, steps: doorScenario.steps.slice(0, 2) }, null, 2);

const hooks = [
  { code: "onDeviceConnect", text: "The board connected. Set up its pins here." },
  { code: "onMessage", text: "The board has news: a click, a pin that changed, a line of serial data." },
  { code: "onCron", text: "It is time for something. Schedules can use your time zone." },
  { code: "setLamp", text: "Your own methods. The dashboard, Home Assistant, a webhook or another board can call them." },
  { code: "this.env.DEVICE", text: "The board: pins, PWM, I2C, SPI, UART, sensors, displays and LED strips." },
  { code: "DEVICE.kv", text: "Values that stay after a restart or a deploy." },
];

const included = [
  { name: "Rollback", url: "/concepts/versioning/", text: "Every deploy is a version. A new one that fails in its first minute is replaced by the last one that worked." },
  { name: "Alerts", url: "/guides/alerts/", text: "A webhook or ntfy message when a board is offline, a script fails or a value crosses a limit. They can live in devicesdk.ts." },
  { name: "History", url: "/concepts/emit-state/", text: "Every value that a script publishes, for seven days, with charts." },
  { name: "Rules on the board", url: "/guides/local-rules/", text: "A button, a level or a timer that works without the server, also after a power cut." },
  { name: "Firmware updates", url: "/guides/updating-firmware/", text: "Signed and over Wi-Fi. A board goes back to its old firmware when the new one fails." },
  { name: "Wi-Fi from a phone", url: "/guides/wifi-setup/", text: "A board that cannot join your network opens its own, with a page to choose another." },
  { name: "Backups", url: "/guides/self-hosting/#backup-and-restore", text: "Encrypted, once a day, with an optional copy on another disk or in S3." },
];

const others = [
  { name: "Home Assistant", url: "/guides/home-assistant/", text: "Boards appear as sensors, switches, lights and numbers, without YAML." },
  { name: "AI coding agents", url: "/mcp/", text: "The server is also an MCP server. An agent can write a script, simulate it, deploy it and read the logs." },
  { name: "Webhooks", url: "/guides/actions/", text: "Signed addresses that call a method of a script from any other service." },
  { name: "MQTT", url: "/guides/mqtt/", text: "Another way for a board to connect, also for hardware with your own firmware." },
  { name: "Prometheus", url: "/guides/prometheus-metrics/", text: "Metrics of the server and the boards, behind a token." },
  { name: "REST API", url: "/api/", text: "Everything that the dashboard does." },
];
</script>

<style scoped>
.top { padding: 2.5rem 0 var(--section); }
.top h1 { max-width: 15ch; }
.top .lead { margin-top: 1.5rem; max-width: 52ch; }
.where { display: grid; margin-top: 3.5rem; }
.where > div { padding: 1.5rem 1.6rem 1.75rem; border-radius: 0.75rem; background: var(--white); }
.where > .server { background: var(--navy); color: var(--white); }
.where svg { height: 4rem; width: auto; margin-bottom: 1.25rem; }
.blue { fill: var(--blue); }
.navy { fill: var(--navy); }
.metal { fill: #c5cceb; }
.on { fill: var(--yellow); stroke: var(--navy); stroke-width: 2; }
.pads { stroke: var(--yellow); stroke-width: 6; stroke-linecap: round; stroke-dasharray: 0 10.2; }
.vents { stroke: var(--navy); stroke-width: 4; stroke-linecap: round; }
.code { stroke: var(--pink); stroke-width: 4; stroke-linecap: round; }
.where h2 { margin-bottom: 0.6rem; font-size: var(--h3); }
.link {
  display: grid;
  align-content: center;
  padding: 0.9rem 1.6rem;
  font-weight: 700;
  line-height: 1.3;
}
@media (min-width: 64rem) {
  .where { grid-template-columns: 1fr 9.5rem 1.15fr 9.5rem 1fr; }
  .link { gap: 0.6rem; padding: 0 0.6rem; text-align: center; }
  .link::after { content: ""; border-top: 4px dotted var(--navy); }
}
.hooks { margin-block: 2rem 1.5rem; }
.rows dt { font-weight: 700; }
.shot { border-radius: 0.75rem; box-shadow: 0 0 0 2px var(--navy); }
</style>
