<template>
  <div>
    <header class="page-header">
      <div>
        <h1 class="page-title">Panel</h1>
        <p class="page-subtitle">Values, charts and controls of the devices in this project.</p>
      </div>
      <div v-if="canEdit && loaded && cards.length > 0" class="page-actions">
        <template v-if="editing">
          <q-btn outline icon="add" label="Add Card" @click="openDialog()" />
          <q-btn unelevated color="primary" label="Done" @click="editing = false" />
        </template>
        <q-btn v-else outline icon="edit" label="Edit" @click="editing = true" />
      </div>
    </header>

    <ErrorNote v-if="error" class="q-mb-md">{{ error }}</ErrorNote>
    <div v-if="!loaded && !error" class="loading"><q-spinner size="24px" /></div>

    <div v-else-if="loaded && cards.length === 0" class="card">
      <EmptyState icon="overview" title="No cards yet">
        Put the values and controls that you use every day on one page.
        <template v-if="canEdit" #actions>
          <q-btn unelevated color="primary" icon="add" label="Add Card" @click="openDialog()" />
        </template>
      </EmptyState>
    </div>

    <div v-else class="panel-grid">
      <PanelCardView
        v-for="(card, i) in cards"
        :key="JSON.stringify([card, copyOf(i)])"
        :project-id="projectId"
        :card="card"
        :feeds="feeds"
        :devices="devices"
        :editing="editing"
      >
        <template v-if="editing" #actions>
          <div class="no-wrap row">
            <q-btn
              flat
              round
              dense
              size="sm"
              icon="chevron_left"
              :disable="i === 0"
              :aria-label="`Move ${cardTitle(card)} back`"
              @click="move(i, -1)"
            />
            <q-btn
              flat
              round
              dense
              size="sm"
              icon="chevron_right"
              :disable="i === cards.length - 1"
              :aria-label="`Move ${cardTitle(card)} forward`"
              @click="move(i, 1)"
            />
            <q-btn flat round dense size="sm" icon="edit" :aria-label="`Edit ${cardTitle(card)}`" @click="openDialog(i)" />
            <q-btn
              flat
              round
              dense
              size="sm"
              icon="delete"
              :aria-label="`Delete ${cardTitle(card)}`"
              @click="save(cards.filter((_, index) => index !== i))"
            />
          </div>
        </template>
      </PanelCardView>
    </div>

    <PanelDeviceFeed
      v-for="device in watched"
      :key="`${projectId}/${device}`"
      :project-id="projectId"
      :device="device"
      @update="feeds[device] = $event"
    />
    <PanelCardDialog
      v-model="showDialog"
      :project-id="projectId"
      :devices="devices"
      :card="editIndex === null ? undefined : cards[editIndex]"
      @save="saveCard"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import EmptyState from '@/components/EmptyState.vue';
import ErrorNote from '@/components/ErrorNote.vue';
import PanelCardDialog from '@/components/panel/PanelCardDialog.vue';
import PanelCardView from '@/components/panel/PanelCardView.vue';
import PanelDeviceFeed from '@/components/panel/PanelDeviceFeed.vue';
import { useProjectRole } from '@/composables/useProjectRole';
import { cardDevices, cardTitle, type DeviceFeed } from '@/lib/panelCards';
import { panelService, type PanelCard } from '@/services/api.service';

const props = defineProps<{ projectId: string; devices: string[] }>();
const { canEdit } = useProjectRole();

const cards = ref<PanelCard[]>([]);
const feeds = ref<Record<string, DeviceFeed>>({});
const loaded = ref(false);
const editing = ref(false);
const error = ref<string | null>(null);
const showDialog = ref(false);
const editIndex = ref<number | null>(null);

const watched = computed(() =>
  [...new Set(cards.value.flatMap(cardDevices))].filter((device) => props.devices.includes(device)),
);

/** How many equal cards come before: moving a card then keeps its chart. */
const copyOf = (index: number) => {
  const text = JSON.stringify(cards.value[index]);
  return cards.value.slice(0, index).filter((card) => JSON.stringify(card) === text).length;
};

const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'Request failed');

async function load() {
  loaded.value = false;
  error.value = null;
  try {
    cards.value = await panelService.get(props.projectId);
    loaded.value = true;
  } catch (err) {
    error.value = messageOf(err);
  }
}

/** Every change is saved at once; one that fails is undone. */
async function save(next: PanelCard[]) {
  const before = cards.value;
  cards.value = next;
  error.value = null;
  try {
    await panelService.set(props.projectId, next);
  } catch (err) {
    cards.value = before;
    error.value = `The panel was not saved: ${messageOf(err)}`;
  }
}

function move(index: number, by: number) {
  const next = [...cards.value];
  const [card] = next.splice(index, 1);
  if (card) next.splice(index + by, 0, card);
  void save(next);
}

function openDialog(index: number | null = null) {
  editIndex.value = index;
  showDialog.value = true;
}

function saveCard(card: PanelCard) {
  const index = editIndex.value;
  void save(index === null ? [...cards.value, card] : cards.value.map((old, i) => (i === index ? card : old)));
}

watch(
  () => props.projectId,
  () => {
    feeds.value = {};
    editing.value = false;
    void load();
  },
  { immediate: true },
);
</script>

<style scoped lang="scss">
.panel-grid {
  display: grid;
  grid-auto-flow: dense;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 16px;

  @media (max-width: 599px) {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
