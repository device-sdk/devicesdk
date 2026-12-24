import { expectTypeOf, test } from "vitest";
import type { I2cBusLike } from "../../src/i2c/index.js";
import type { DeviceSenderInterface } from "../../src/index.js";

test("env.DEVICE can be passed to the sensor drivers", () => {
	expectTypeOf<DeviceSenderInterface>().toExtend<I2cBusLike>();
});
