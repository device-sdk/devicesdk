import type { FlashDeviceType } from '@/services/api.service';

export const BOARD_NAMES: Record<FlashDeviceType, string> = {
  'pico-w': 'Pico W',
  'pico2-w': 'Pico 2 W',
  esp32: 'ESP32',
  esp32c3: 'ESP32-C3',
  esp32c61: 'ESP32-C61',
  esp32s3: 'ESP32-S3',
};

export const isBoard = (value: unknown): value is FlashDeviceType =>
  typeof value === 'string' && value in BOARD_NAMES;
