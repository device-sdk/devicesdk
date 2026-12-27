<template>
  <q-page class="page">
    <ErrorNote v-if="error" :retry="load">{{ error }}</ErrorNote>
    <div v-else-if="!example" class="loading"><q-spinner size="24px" /></div>
    <template v-else>
      <header class="page-header">
        <div class="intro">
          <h1 class="page-title">{{ example.title }}</h1>
          <p class="page-subtitle">{{ example.description }}</p>
        </div>
        <div class="page-actions">
          <q-select
            v-model="board"
            :options="boardOptions"
            outlined
            emit-value
            map-options
            aria-label="Board"
            style="width: 140px"
            @update:model-value="load"
          />
          <q-btn unelevated color="primary" label="Install" @click="showInstall = true" />
        </div>
      </header>

      <div class="stack">
        <p class="how">
          <template v-for="(part, index) in how" :key="index">
            <strong v-if="part.startsWith('**')">{{ part.slice(2, -2) }}</strong>
            <code v-else-if="part.startsWith('`')">{{ part.slice(1, -1) }}</code>
            <template v-else>{{ part }}</template>
          </template>
        </p>

        <div v-if="example.pins.length" class="columns">
          <section class="card card__body">
            <h2 class="card__title">Parts</h2>
            <ul class="list">
              <li>{{ BOARD_NAMES[example.board] }}</li>
              <li v-for="part in example.parts" :key="part">{{ part }}</li>
            </ul>
          </section>
          <section class="card card__body">
            <h2 class="card__title">Wiring</h2>
            <dl class="facts q-mt-sm">
              <div v-for="pin in example.pins" :key="pin.name">
                <dt>{{ pin.connect }}</dt>
                <dd class="pin">GPIO {{ pin.pin }}</dd>
              </div>
            </dl>
            <ul class="list">
              <li v-for="wire in example.wiring" :key="wire">{{ wire }}</li>
            </ul>
          </section>
        </div>

        <section>
          <div class="row items-center justify-between q-mb-sm">
            <h2 class="section-title">Script</h2>
            <q-btn flat round dense icon="content_copy" aria-label="Copy script" @click="copy" />
          </div>
          <div class="card script"><CodeEditor :model-value="example.script" readonly /></div>
        </section>
      </div>

      <InstallExampleDialog v-model="showInstall" v-model:board="board" :example="example" @update:board="load" />
    </template>
  </q-page>
</template>

<script setup lang="ts">
import { copyToClipboard, useQuasar } from 'quasar';
import { computed, defineAsyncComponent, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import ErrorNote from '@/components/ErrorNote.vue';
import InstallExampleDialog from '@/components/InstallExampleDialog.vue';
import { BOARD_NAMES, isBoard } from '@/lib/boards';
import { type ExampleDetail, exampleService, type FlashDeviceType } from '@/services/api.service';

const CodeEditor = defineAsyncComponent(() => import('@/components/CodeEditor.vue'));

const $q = useQuasar();
const route = useRoute();
const id = route.params.exampleId as string;

const example = ref<ExampleDetail | null>(null);
const error = ref<string | null>(null);
const showInstall = ref(false);
const board = ref<FlashDeviceType>(isBoard(route.query.board) ? route.query.board : 'pico-w');
const boardOptions = computed(() =>
  (example.value?.boards ?? []).map((value) => ({ value, label: BOARD_NAMES[value] })),
);
/** Bold and code of the text, as separate pieces. */
const how = computed(() => example.value?.how.split(/(\*\*.+?\*\*|`.+?`)/).filter(Boolean) ?? []);

async function load() {
  error.value = null;
  try {
    const { examples } = await exampleService.list();
    const boards = examples.find((item) => item.id === id)?.boards;
    if (!boards) throw new Error('This automation does not exist');
    if (!boards.includes(board.value)) board.value = boards[0]!;
    example.value = await exampleService.get(id, board.value);
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Failed to load the automation';
  }
}

async function copy() {
  await copyToClipboard(example.value?.script ?? '');
  $q.notify({ type: 'positive', message: 'Script copied to clipboard' });
}

onMounted(load);
</script>

<style scoped lang="scss">
.intro {
  flex: 1 1 260px;
}

.how {
  max-width: 720px;
  margin: 0;
}

.list {
  margin: 12px 0 0;
  padding-left: 18px;
  color: var(--text-muted);

  li + li {
    margin-top: 6px;
  }
}

.pin {
  flex: none;
  font-weight: 500;
}

.script {
  overflow: hidden;
}
</style>
