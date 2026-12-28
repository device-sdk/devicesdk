<template>
  <section class="pink hero">
    <div class="wrap">
      <h1>Run your house on TypeScript</h1>
      <div class="intro">
        <p class="lead">
          Write a class for each ESP32 or Pico board. A server at home runs it, so a change is a deploy, not a new flash.
          Free and open source.
        </p>
        <div class="actions">
          <a class="button main" :href="QUICKSTART_URL">Open the quickstart</a>
          <a class="button" :href="GITHUB_URL">See it on GitHub</a>
        </div>
      </div>
      <HouseDemo />
    </div>
  </section>

  <section class="section">
    <div class="wrap">
      <h2>Flash once, then just deploy</h2>
      <ol class="steps">
        <li>
          <div class="stack">
            <h3>Start the server</h3>
            <p>One container on a Raspberry Pi, a NUC, a NAS or any computer with Docker that stays on.</p>
          </div>
          <CodeBlock name="docker-compose.yml" :code="compose" plain />
        </li>
        <li>
          <div class="stack">
            <h3>Write a script and send it</h3>
            <p>The CLI needs the certificate that your server made for itself. In the dashboard you can do this step without the CLI.</p>
          </div>
          <CodeBlock :code="commands" plain />
        </li>
        <li>
          <div class="stack">
            <h3>Flash the board over USB</h3>
            <p>It gets a ready-made firmware, your Wi-Fi and the address of your server. After this, every deploy goes over Wi-Fi.</p>
          </div>
          <CodeBlock :code="`npx @devicesdk/cli flash device`" plain />
        </li>
      </ol>
      <p class="every">The <a :href="QUICKSTART_URL">quickstart</a> has every detail of these steps.</p>
    </div>
  </section>

  <section class="section pale">
    <div class="wrap">
      <h2>{{ gallery.examples.length }} automations are ready to install</h2>
      <p class="lead after">Each one has a list of parts, the wiring for your board and a tested script.</p>
      <ul class="run">
        <li v-for="example in gallery.examples" :key="example.id">
          <a :href="`${DOCS_URL}/automations/${example.id}/`">{{ example.title }}</a>
        </li>
      </ul>
      <a class="button" href="/examples/">Choose by the parts you have</a>
    </div>
  </section>

  <section class="section">
    <div class="wrap">
      <div class="split head">
        <h2>The dashboard is on your server too</h2>
        <p class="lead">
          Put values, charts and switches of several boards on one page, and open it on your phone. The same place has the
          logs, the history, the script editor and the earlier versions.
        </p>
      </div>
      <div class="screens">
        <img
          class="desktop"
          src="/images/dashboard-panel.webp"
          srcset="/images/dashboard-panel-960.webp 960w, /images/dashboard-panel.webp 1920w"
          sizes="(min-width: 80rem) 62rem, 90vw"
          width="1920"
          height="1150"
          loading="lazy"
          alt="The panel of a project in the dashboard, with demo data: temperature, target and heating of a living room, a chart of 24 hours, and switches for a light and a garage door."
        >
        <img
          class="phone"
          src="/images/dashboard-phone.webp"
          width="780"
          height="1560"
          loading="lazy"
          alt="The same panel on a phone."
        >
      </div>
    </div>
  </section>

  <section class="section pale">
    <div class="wrap">
      <h2>What if…</h2>
      <dl class="questions">
        <div v-for="item in questions" :key="item.question">
          <dt>{{ item.question }}</dt>
          <dd>{{ item.answer }} <a :href="`${DOCS_URL}${item.url}`">{{ item.link }}</a></dd>
        </div>
      </dl>
    </div>
  </section>

  <section class="section">
    <div class="wrap">
      <div class="split head">
        <h2>Six boards to choose from</h2>
        <p class="lead">
          We test on a real ESP32-C61. The other five pass their tests in simulation. The
          <a :href="`${DOCS_URL}/hardware/support-matrix/`">support matrix</a> says what was tested on each.
        </p>
      </div>
      <BoardRow />
    </div>
  </section>

  <StartHere />
</template>

<script setup lang="ts">
import BoardRow from "@/components/BoardRow.vue";
import CodeBlock from "@/components/CodeBlock.vue";
import StartHere from "@/components/StartHere.vue";
import { usePageData } from "@/composables/usePageContent";
import { useSiteHead } from "@/composables/useSiteHead";
import { DOCS_URL, GITHUB_URL, QUICKSTART_URL } from "@/config";
import HouseDemo from "@/demo/HouseDemo.vue";
import compose from "@/samples/docker-compose.yml?raw";
import gallery from "../../../../examples/gallery/gallery.json";

useSiteHead(usePageData());

const commands = `export NODE_EXTRA_CA_CERTS=$PWD/ca.pem
npx @devicesdk/cli login --host https://devicesdk.local:8080
npx @devicesdk/cli init my-house
cd my-house
npx @devicesdk/cli deploy`;

const questions = [
  {
    question: "the server or the Wi-Fi goes down?",
    answer: "The board keeps the rules that you saved on it, like a button for a lamp, and can turn a heater off by itself.",
    link: "Rules without the server",
    url: "/guides/local-rules/",
  },
  {
    question: "I deploy a bug?",
    answer: "If a new version fails in its first minute, the server goes back to the last one that worked and tells you why.",
    link: "Versions and rollback",
    url: "/concepts/versioning/",
  },
  {
    question: "I have no board yet?",
    answer: "Run the script against a virtual board in your browser with devicesdk dev, or check it in the terminal with devicesdk test.",
    link: "Testing without hardware",
    url: "/guides/testing/",
  },
  {
    question: "I already use Home Assistant?",
    answer: "Your boards appear there as sensors, switches, lights and numbers, without YAML.",
    link: "Home Assistant",
    url: "/guides/home-assistant/",
  },
  {
    question: "the disk of the server dies?",
    answer: "Everything is in one folder. The server makes an encrypted backup of it every day, and can copy it to another disk or an S3 bucket.",
    link: "Backup and restore",
    url: "/guides/self-hosting/#backup-and-restore",
  },
  {
    question: "you stop working on it?",
    answer: "It keeps running. The server, the firmware and the dashboard are open source, there is no account with us, and nothing sends data to us.",
    link: "What runs where",
    url: "/concepts/architecture/",
  },
];
</script>

<style scoped>
.hero { padding-top: 1.25rem; overflow: hidden; }
.intro {
  display: grid;
  gap: 1.5rem 4rem;
  margin-block: 1.25rem 2rem;
}
.intro .actions { align-content: start; }
@media (min-width: 64rem) {
  /* One line, as wide as the house and its script. */
  .hero h1 { font-size: min(5.4rem, 6.4vw); white-space: nowrap; }
  .intro { grid-template-columns: 1fr auto; gap: 2.5rem; margin-bottom: 1.5rem; }
}
@media (min-width: 80rem) {
  .intro { grid-template-columns: minmax(0, 8fr) minmax(0, 5fr); }
}

.steps { counter-reset: step; margin-top: 3rem; }
.steps li {
  counter-increment: step;
  position: relative;
  display: grid;
  gap: 1.25rem 4rem;
  padding: 0 0 2.75rem 4.5rem;
}
.steps li::before {
  content: counter(step);
  position: absolute;
  left: 0;
  top: -0.35rem;
  display: grid;
  place-items: center;
  width: 2.75rem;
  height: 2.75rem;
  border-radius: 50%;
  background: var(--navy);
  color: var(--white);
  font: 850 1.25rem / 1 var(--display);
}
/* The wire from one step to the next. */
.steps li:not(:last-child)::after {
  content: "";
  position: absolute;
  left: calc(1.375rem - 2px);
  top: 2.4rem;
  bottom: 0.35rem;
  width: 4px;
  background: var(--pink);
}
.steps li:last-child { padding-bottom: 0; }
@media (min-width: 60rem) {
  .steps li { grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); align-items: start; }
}
@media (max-width: 40rem) {
  .steps li { padding-left: 0; padding-top: 3.25rem; }
  .steps li::before { top: 0; }
  .steps li:not(:last-child)::after { display: none; }
}

.every { margin-top: 2.5rem; }
@media (min-width: 40.01rem) { .every { padding-left: 4.5rem; } }

.after { margin-top: 1rem; }
.run {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem 1.75rem;
  margin-block: 2.5rem 2.75rem;
  font: 850 clamp(1.35rem, 1rem + 1.75vw, 2.375rem) / 1.3 var(--display);
  letter-spacing: -0.015em;
}
.run a { color: var(--navy); text-decoration: none; padding-inline: 0.15em; margin-inline: -0.15em; border-radius: 0.2em; }

.head { align-items: end; margin-bottom: 3rem; }
.screens { position: relative; padding-right: 9%; padding-bottom: 3rem; }
.screens img { border-radius: 0.75rem; box-shadow: 0 0 0 2px var(--navy); }
.desktop { width: 100%; }
.phone { position: absolute; right: 0; bottom: 0; width: 21%; }
@media (max-width: 40rem) {
  .screens { padding: 0; }
  .desktop { display: none; }
  .phone { position: static; width: 78%; margin-inline: auto; }
}

.questions { display: grid; gap: 2.5rem 4rem; margin-top: 2.75rem; }
.questions dt { margin-bottom: 0.5rem; font: 850 var(--h3) / 1.25 var(--display); }
.questions dd { max-width: 48ch; }
.questions a { white-space: nowrap; }
@media (min-width: 48rem) { .questions { grid-template-columns: 1fr 1fr; } }
</style>
