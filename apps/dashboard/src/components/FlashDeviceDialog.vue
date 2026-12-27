<template>
  <q-dialog
    :model-value="modelValue"
    :persistent="busy"
    @update:model-value="$emit('update:modelValue', $event)"
    @show="reset"
  >
    <q-card>
      <DialogHead title="Flash firmware" :disable="busy" />

      <q-card-section v-if="!hasScript">
        This device has no script yet, so it couldn't connect. Upload a script first, then come back to flash it.
      </q-card-section>

      <q-card-section v-else-if="phase === 'form'">
        <ErrorNote v-if="error" class="q-mb-md">{{ error }}</ErrorNote>
        <q-form class="stack" @submit="submit">
          <q-btn-toggle
            v-model="board"
            :options="boards"
            spread
            unelevated
            class="board-choice"
          />

          <div v-if="isEsp32 && !canUseSerial">
            <p>
              This browser can't write to the board. Open this page in Chrome or Edge on a computer, over HTTPS, or run:
            </p>
            <CommandBlock :command="`npx @devicesdk/cli flash ${deviceId}`" />
          </div>
          <template v-else>
            <q-input
              v-model="ssid"
              outlined
              label="Wi-Fi name"
              :hint="isEsp32 ? '2.4 GHz only. Leave empty to set it up later from a phone' : '2.4 GHz networks only'"
              autocomplete="off"
              lazy-rules
              :rules="[(value: string) => isEsp32 || !!value || 'Enter the Wi-Fi name', maxBytes(32)]"
            />
            <q-input
              v-model="pass"
              outlined
              label="Wi-Fi password"
              :type="showPass ? 'text' : 'password'"
              autocomplete="off"
              lazy-rules
              :rules="[maxBytes(63)]"
            >
              <template #append>
                <q-btn
                  flat
                  round
                  dense
                  :icon="showPass ? 'visibility_off' : 'visibility'"
                  :aria-label="showPass ? 'Hide password' : 'Show password'"
                  @click="showPass = !showPass"
                />
              </template>
            </q-input>
            <q-input
              v-model="host"
              outlined
              label="Server address"
              hint="How the device reaches this server, for example devicesdk.local:8080"
              autocomplete="off"
              lazy-rules
              :rules="[required('Enter the server address'), maxBytes(32), reachable]"
            />
            <div v-if="mqttPort">
              <q-btn-toggle
                v-model="connectWith"
                :options="transports"
                spread
                unelevated
                class="board-choice"
              />
              <p class="text-muted q-mt-sm q-mb-none">
                How the board connects. MQTT also needs port {{ mqttPort }} of the server.
              </p>
            </div>
            <p class="text-muted q-mb-none">
              The device gets a new access token. A board already running as this device stops connecting.
            </p>
            <q-btn
              unelevated
              color="primary"
              type="submit"
              :loading="busy"
              :label="isEsp32 ? 'Connect and flash' : 'Download firmware'"
            />
          </template>
        </q-form>
      </q-card-section>

      <q-card-section v-else-if="phase === 'flashing'">
        <div class="q-mb-sm text-weight-medium" role="status">{{ stageText }}</div>
        <q-linear-progress
          rounded
          size="6px"
          :indeterminate="stage !== 'writing'"
          :value="percent / 100"
        />
        <p class="text-muted q-mt-md q-mb-none">Keep the board plugged in and this page open.</p>
      </q-card-section>

      <q-card-section v-else>
        <ol v-if="!isEsp32" class="steps">
          <li>Hold the <strong>BOOTSEL</strong> button while you plug the board into USB.</li>
          <li>A drive named <strong>{{ board === 'pico-w' ? 'RPI-RP2' : 'RP2350' }}</strong> appears.</li>
          <li>Copy <strong>{{ PICO_FILE }}</strong> to it. The board restarts by itself.</li>
        </ol>
        <div v-if="connection === 'online'" class="row items-center text-positive" role="status">
          <q-icon name="check_circle" size="20px" class="q-mr-sm" /> The device is online.
        </div>
        <WifiSetupSteps
          v-else-if="isEsp32 && !ssid && setup"
          intro="The device opens its own network in a few seconds."
          v-bind="setup"
        />
        <div v-else-if="connection === 'waiting'" class="row items-center" role="status">
          <q-spinner size="20px" class="q-mr-sm" /> Waiting for the device to connect...
        </div>
        <div v-else>
          <p>The device hasn't connected yet. Check that:</p>
          <ul class="steps">
            <li>the Wi-Fi name and password are right, and the network is 2.4 GHz;</li>
            <li>the device can reach <code>{{ host }}</code> from that network.</li>
          </ul>
          <template v-if="setup">
            <p>To change the Wi-Fi without a cable:</p>
            <WifiSetupSteps intro="The device opens its own network when it can't join the Wi-Fi." v-bind="setup" class="q-mb-md" />
          </template>
          <q-btn outline label="Try again" @click="phase = 'form'" />
        </div>
      </q-card-section>

      <q-card-section v-if="log">
        <details>
          <summary class="text-muted cursor-pointer">Details</summary>
          <pre class="code-box q-mt-sm" style="max-height: 200px">{{ log }}</pre>
        </details>
      </q-card-section>
    </q-card>
  </q-dialog>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import {
  deviceService,
  firmwareService,
  type FlashDeviceType,
  type Transport,
} from '@/services/api.service';
import CommandBlock from '@/components/CommandBlock.vue';
import DialogHead from '@/components/DialogHead.vue';
import ErrorNote from '@/components/ErrorNote.vue';
import WifiSetupSteps from '@/components/WifiSetupSteps.vue';
import { flashEsp32, requestSerialPort, webSerialSupported, type FlashStage } from '@/lib/webFlash';

const PICO_FILE = 'devicesdk-client.uf2';
const POLL_MS = 3000;
const CONNECT_TIMEOUT_MS = 120_000;

const props = defineProps<{
  modelValue: boolean;
  projectId: string;
  deviceId: string;
  hasScript: boolean;
  /** Port of the MQTT broker, when the server has one. */
  mqttPort?: number | null;
  /** How the board is connected now. */
  transport?: string | null;
}>();
defineEmits<{ 'update:modelValue': [value: boolean] }>();

type Board = 'esp32' | 'pico-w' | 'pico2-w';
const boards: { label: string; value: Board }[] = [
  { label: 'ESP32', value: 'esp32' },
  { label: 'Pico W', value: 'pico-w' },
  { label: 'Pico 2 W', value: 'pico2-w' },
];
const transports: { label: string; value: Transport }[] = [
  { label: 'WebSocket', value: 'websocket' },
  { label: 'MQTT', value: 'mqtt' },
];
const LOCAL_ONLY = /^(localhost|127\.|\[::1\])/;

const canUseSerial = webSerialSupported();
const board = ref<Board>('esp32');
const ssid = ref('');
const pass = ref('');
const showPass = ref(false);
const host = ref(LOCAL_ONLY.test(window.location.host) ? '' : window.location.host);

const connectWith = ref<Transport>('websocket');

const phase = ref<'form' | 'flashing' | 'done'>('form');
const busy = ref(false);
const stage = ref<FlashStage>('connecting');
const percent = ref(0);
const error = ref<string | null>(null);
const log = ref('');
const setup = ref<{ network: string; password: string } | null>(null);
const connection = ref<'waiting' | 'online' | 'timeout'>('waiting');

const isEsp32 = computed(() => board.value === 'esp32');
const stageText = computed(
  () =>
    ({
      connecting: 'Connecting to the board...',
      downloading: 'Preparing the firmware...',
      writing: `Writing the firmware: ${percent.value}%`,
      restarting: 'Restarting the board...',
    })[stage.value],
);

const required = (message: string) => (value: string) => !!value || message;
const maxBytes = (max: number) => (value: string) =>
  new TextEncoder().encode(value).length <= max || `Must be at most ${max} characters`;
const reachable = (value: string) =>
  !LOCAL_ONLY.test(value) || 'The device can\'t reach this address. Use the server\'s network address.';

let timer: ReturnType<typeof setTimeout> | undefined;

function reset() {
  clearTimeout(timer);
  phase.value = 'form';
  error.value = null;
  log.value = '';
  connectWith.value = props.mqttPort && props.transport === 'mqtt' ? 'mqtt' : 'websocket';
}

function download(type: FlashDeviceType) {
  return firmwareService.download(props.projectId, props.deviceId, {
    device_type: type,
    ssid: ssid.value,
    pass: pass.value,
    host: host.value,
    ...(connectWith.value === 'mqtt' ? { transport: connectWith.value } : {}),
  });
}

function saveFile(data: ArrayBuffer) {
  const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = PICO_FILE;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function submit() {
  error.value = null;
  log.value = '';
  busy.value = true;
  try {
    // The browser only shows the port list right after the click, so this
    // comes before anything else that waits.
    const port = isEsp32.value ? await requestSerialPort() : null;
    if (isEsp32.value && !port) return;
    const before = await deviceService.getStatus(props.projectId, props.deviceId);
    if (port) {
      stage.value = 'connecting';
      phase.value = 'flashing';
      await flashEsp32(port, {
        getFirmware: download,
        onStage: (next, value) => {
          stage.value = next;
          percent.value = value;
        },
        onLog: (text) => {
          log.value += text;
        },
      });
    } else {
      saveFile(await download(board.value));
    }
    // Only a hint for the last step, so a failure here is not an error.
    setup.value = isEsp32.value
      ? await deviceService.getWifiSetup(props.projectId, props.deviceId).catch(() => null)
      : null;
    phase.value = 'done';
    waitForDevice(before.connected_since);
  } catch (e) {
    phase.value = 'form';
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

/** The new firmware is up once the device has a different connection. */
function waitForDevice(previousConnection: number | null) {
  connection.value = 'waiting';
  const deadline = Date.now() + CONNECT_TIMEOUT_MS;
  const check = async () => {
    const status = await deviceService
      .getStatus(props.projectId, props.deviceId)
      .catch(() => null);
    if (phase.value !== 'done' || !props.modelValue) return;
    if (status?.connected && status.connected_since !== previousConnection) {
      connection.value = 'online';
    } else {
      // Copying the file to a Pico takes as long as the user needs.
      if (isEsp32.value && Date.now() > deadline) connection.value = 'timeout';
      timer = setTimeout(() => void check(), POLL_MS);
    }
  };
  clearTimeout(timer);
  timer = setTimeout(() => void check(), POLL_MS);
}

onUnmounted(() => clearTimeout(timer));
</script>

<style scoped>
.board-choice {
  display: flex;
}
</style>
