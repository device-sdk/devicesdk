// Starter templates surfaced in the device script editor's "Load Template"
// dropdown. The list controls dropdown order; templateCode keys must match
// the dropdown values exactly.

export const scriptTemplates = [
  { label: 'Basic Blink', value: 'blink' },
  { label: 'Temperature Monitor', value: 'temperature' },
  { label: 'I2C Sensor Reader', value: 'i2c' },
  { label: 'PWM Motor Control', value: 'pwm' },
  { label: 'Button LED Toggle', value: 'button' },
  { label: 'GPIO Input Monitor', value: 'gpio' },
];

export const templateCode: Record<string, string> = {
  blink: `/**
 * Basic Blink - toggles the onboard LED every second.
 *
 * Works out of the box on any DeviceSDK-supported board.
 * Pin 99 is the virtual onboard LED (no wiring required).
 */
import { DeviceEntrypoint } from '@devicesdk/core';

const LED_PIN = 99;          // Onboard LED (virtual pin 99)
const INTERVAL_MS = 1000;    // Blink every 1 second

export default class BlinkDevice extends DeviceEntrypoint {
  private blinkTimer: ReturnType<typeof setInterval> | null = null;
  private ledOn = false;

  async onDeviceConnect() {
    console.info('Device connected - starting blink');
    this.ledOn = false;
    await this.env.DEVICE.setGpioState(LED_PIN, 'low');

    this.blinkTimer = setInterval(() => {
      this.ledOn = !this.ledOn;
      this.env.DEVICE.setGpioState(LED_PIN, this.ledOn ? 'high' : 'low')
        .catch((err) => console.error('Blink GPIO error:', err));
    }, INTERVAL_MS);
  }

  async onDeviceDisconnect() {
    if (this.blinkTimer !== null) {
      clearInterval(this.blinkTimer);
      this.blinkTimer = null;
    }
    console.info('Device disconnected - blink stopped');
  }
}`,
  temperature: `/**
 * Temperature Monitor - reads the sensor inside the chip every minute.
 *
 * Works on any DeviceSDK-supported board, without wiring. The reading is a few
 * degrees above the room, because the chip warms itself.
 */
import { DeviceEntrypoint } from '@devicesdk/core';

export default class TemperatureMonitor extends DeviceEntrypoint {
  crons = { sample: '* * * * *' }; // Every minute

  async onDeviceConnect() {
    await this.sample();
  }

  async onCron() {
    await this.sample();
  }

  private async sample() {
    const result = await this.env.DEVICE.getTemperature();
    if (result.type !== 'temperature_result') return;

    const celsius = Math.round(result.payload.celsius * 10) / 10;
    // Shows up on the State page, with its history
    await this.env.DEVICE.emitState('chip_temperature', celsius);
    console.info(\`Temperature: \${celsius}°C\`);
  }
}`,
  i2c: `/**
 * I2C Sensor Reader - reads a BME280 (or BMP280) every minute.
 *
 * Wiring:
 *   SDA → SDA_PIN    VCC → 3.3V
 *   SCL → SCL_PIN    GND → GND
 *
 * '@devicesdk/core/i2c' also has SHT3x, BH1750, ADS1115 and INA219.
 */
import { DeviceEntrypoint } from '@devicesdk/core';
import { BME280 } from '@devicesdk/core/i2c';

const SDA_PIN = 4;
const SCL_PIN = 5;

export default class I2CSensorReader extends DeviceEntrypoint {
  crons = { sample: '* * * * *' }; // Every minute
  private sensor = new BME280(this.env.DEVICE); // { address: '0x77' } on some boards

  async onDeviceConnect() {
    await this.env.DEVICE.sendCommand({
      type: 'i2c_configure',
      payload: { bus: 0, sda_pin: SDA_PIN, scl_pin: SCL_PIN, frequency: 100_000 },
    });
  }

  async onCron() {
    const { temperatureC, humidityPct, pressureHpa } = await this.sensor.read();
    await this.env.DEVICE.emitState('temperature', temperatureC);
    await this.env.DEVICE.emitState('pressure', pressureHpa);
    // A BMP280 has no humidity sensor
    if (humidityPct !== undefined) {
      await this.env.DEVICE.emitState('humidity', humidityPct);
    }
  }
}`,
  pwm: `/**
 * PWM Motor Control - sweeps a servo or DC motor speed up and down.
 *
 * Wiring (servo motor):
 *   Signal → GP15 (PWM)
 *   VCC    → 5V (external supply recommended)
 *   GND    → GND (common ground with Pico)
 *
 * Standard servo: 50 Hz, duty cycle 5%–10% (1ms–2ms pulse).
 */
import { DeviceEntrypoint } from '@devicesdk/core';

const PWM_PIN = 15;       // GP15
const FREQUENCY = 50;     // 50 Hz for standard servo
const STEP_MS = 20;       // Step every 20ms
const STEP_SIZE = 0.001;  // Duty cycle step (0.1% per tick)

export default class PwmMotorControl extends DeviceEntrypoint {
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private dutyCycle = 0.05;   // Start at 5% (servo min position)
  private ascending = true;

  async onDeviceConnect() {
    console.info('PWM motor control connected');

    // Initialise PWM at minimum position
    await this.env.DEVICE.setPwmState(PWM_PIN, FREQUENCY, this.dutyCycle);
    console.info(\`PWM started on GP\${PWM_PIN} @ \${FREQUENCY} Hz - sweeping 5%–10%\`);

    // Sweep duty cycle back and forth
    this.sweepTimer = setInterval(() => {
      if (this.ascending) {
        this.dutyCycle = Math.min(0.10, this.dutyCycle + STEP_SIZE);
        if (this.dutyCycle >= 0.10) this.ascending = false;
      } else {
        this.dutyCycle = Math.max(0.05, this.dutyCycle - STEP_SIZE);
        if (this.dutyCycle <= 0.05) this.ascending = true;
      }
      this.env.DEVICE.setPwmState(PWM_PIN, FREQUENCY, this.dutyCycle)
        .catch((err) => console.error('PWM sweep error:', err));
    }, STEP_MS);
  }

  async onDeviceDisconnect() {
    if (this.sweepTimer !== null) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    console.info('PWM motor control disconnected');
  }
}`,
  button: `/**
 * Button LED Toggle - press a button to toggle the onboard LED.
 *
 * Wiring:
 *   Button: one leg → GP20, other leg → GND
 *   (uses internal pull-up; no external resistor needed)
 *
 * LED state persists across device reconnections via KV storage.
 */
import { DeviceEntrypoint, type DeviceResponse } from '@devicesdk/core';

const BUTTON_PIN = 20;  // GP20
const LED_PIN = 99;     // Onboard LED (virtual pin 99)

export default class ButtonLedToggle extends DeviceEntrypoint {
  private lastPressAt = 0;
  private readonly DEBOUNCE_MS = 50;

  // NOTE: Use DEVICE.kv for state that must survive reconnections.
  // Class properties are reset every time the device reconnects.

  async onDeviceConnect() {
    console.info('Button LED toggle connected');

    // Enable GPIO input monitoring on the button pin with pull-up
    await this.env.DEVICE.configureGpioInputMonitoring(BUTTON_PIN, true, 'up');

    // Restore LED to its last known state
    const ledOn = (await this.env.DEVICE.kv.get<boolean>('ledOn')) ?? false;
    await this.env.DEVICE.setGpioState(LED_PIN, ledOn ? 'high' : 'low');

    console.info(\`Ready! LED is \${ledOn ? 'ON' : 'OFF'}. Press button on GP\${BUTTON_PIN}.\`);
  }

  async onDeviceDisconnect() {
    console.info('Button LED toggle disconnected');
  }

  async onMessage(message: DeviceResponse) {
    // Button pressed = pin goes LOW (pull-up resistor keeps it HIGH at rest)
    if (
      message.type === 'gpio_state_changed' &&
      message.payload.pin === BUTTON_PIN &&
      message.payload.state === 'low'
    ) {
      const now = Date.now();
      if (now - this.lastPressAt < this.DEBOUNCE_MS) return;
      this.lastPressAt = now;

      const ledOn = !((await this.env.DEVICE.kv.get<boolean>('ledOn')) ?? false);

      // Persist BEFORE updating hardware so state is never lost
      await this.env.DEVICE.kv.put('ledOn', ledOn);
      await this.env.DEVICE.setGpioState(LED_PIN, ledOn ? 'high' : 'low');

      console.info(\`LED \${ledOn ? 'ON' : 'OFF'}\`);
    }
  }
}`,
  gpio: `/**
 * GPIO Input Monitor - logs state changes on multiple input pins.
 *
 * Wiring (example: two pushbuttons):
 *   Button A → GP16 → GND  (pull-up enabled)
 *   Button B → GP17 → GND  (pull-up enabled)
 *
 * Extend MONITORED_PINS to watch more pins (max depends on board).
 */
import { DeviceEntrypoint, type DeviceResponse } from '@devicesdk/core';

// Pins to monitor - add or remove as needed
const MONITORED_PINS: number[] = [16, 17];

export default class GpioInputMonitor extends DeviceEntrypoint {
  async onDeviceConnect() {
    console.info('GPIO input monitor connected');

    // Enable monitoring on every configured pin
    for (const pin of MONITORED_PINS) {
      await this.env.DEVICE.configureGpioInputMonitoring(pin, true, 'up');
      console.info(\`Monitoring GP\${pin}\`);
    }

    console.info('Listening for GPIO state changes...');
  }

  async onDeviceDisconnect() {
    console.info('GPIO input monitor disconnected');
  }

  async onMessage(message: DeviceResponse) {
    if (message.type === 'gpio_state_changed' && MONITORED_PINS.includes(message.payload.pin)) {
      const { pin, state } = message.payload;
      const label = state === 'low' ? 'PRESSED' : 'RELEASED';
      console.info(\`GP\${pin} → \${label} (\${state})\`);
    }
  }
}`,
};
