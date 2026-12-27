import type { FlashDeviceType } from '@/services/api.service';

/** Chips with published firmware, by the name esptool reports. */
const CHIPS: Record<string, { type: FlashDeviceType; minFlashMb: number }> = {
  ESP32: { type: 'esp32', minFlashMb: 4 },
  'ESP32-C3': { type: 'esp32c3', minFlashMb: 4 },
  'ESP32-S3': { type: 'esp32s3', minFlashMb: 4 },
  'ESP32-C61': { type: 'esp32c61', minFlashMb: 8 },
};

const FLASH_BAUD = 460_800;

export type FlashStage = 'connecting' | 'downloading' | 'writing' | 'restarting';

/** Browsers only expose serial ports in Chromium, over HTTPS or localhost. */
export function webSerialSupported(): boolean {
  return window.isSecureContext && 'serial' in navigator;
}

/** Asks the user for a port. Must run inside a click handler. Null = cancelled. */
export async function requestSerialPort(): Promise<SerialPort | null> {
  try {
    return await navigator.serial.requestPort();
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') return null;
    throw error;
  }
}

/** Picks the firmware for the detected board, or explains why there is none. */
export function firmwareForChip(chip: string, flashSize: string | undefined): FlashDeviceType {
  const match = CHIPS[chip];
  if (!match) {
    throw new Error(`This board has an ${chip}. DeviceSDK supports ${Object.keys(CHIPS).join(', ')}.`);
  }
  const mb = Number(flashSize?.match(/^(\d+)MB$/)?.[1] ?? 0);
  if (mb < match.minFlashMb) {
    throw new Error(`The ${chip} firmware needs ${match.minFlashMb} MB of flash; this board has ${flashSize ?? 'an unknown size'}.`);
  }
  return match.type;
}

/**
 * Detects the board, fetches its firmware and writes it. The firmware is only
 * requested once the board answered, because each download gives the device a
 * new access token.
 */
export async function flashEsp32(
  port: SerialPort,
  options: {
    getFirmware: (type: FlashDeviceType) => Promise<ArrayBuffer>;
    onStage: (stage: FlashStage, percent: number) => void;
    onLog: (line: string) => void;
  },
): Promise<void> {
  options.onStage('connecting', 0);
  const { ESPLoader, Transport } = await import('esptool-js');
  const transport = new Transport(port);
  try {
    const loader = new ESPLoader({
      transport,
      baudrate: FLASH_BAUD,
      terminal: {
        clean: () => undefined,
        write: (text) => options.onLog(text),
        writeLine: (text) => options.onLog(`${text}\n`),
      },
    });
    await loader.main();
    const type = firmwareForChip(loader.chip.CHIP_NAME, await loader.detectFlashSize());

    options.onStage('downloading', 0);
    const image = new Uint8Array(await options.getFirmware(type));

    options.onStage('writing', 0);
    await loader.writeFlash({
      // Merged image: bootloader, partition table and app.
      fileArray: [{ data: image, address: 0 }],
      flashMode: 'keep',
      flashFreq: 'keep',
      flashSize: 'keep',
      eraseAll: false,
      compress: true,
      reportProgress: (_file, written, total) =>
        options.onStage('writing', Math.round((written / total) * 100)),
    });
    options.onStage('restarting', 100);
    await loader.after('hard_reset');
  } finally {
    // Releases the port, so another attempt or program can open it.
    await transport.disconnect().catch(() => undefined);
  }
}
