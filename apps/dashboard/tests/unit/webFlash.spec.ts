import { beforeEach, describe, expect, it, vi } from "vitest";
import { firmwareForChip, flashEsp32 } from "@/lib/webFlash";

const loader = vi.hoisted(() => ({
  chip: { CHIP_NAME: "ESP32-C61" },
  main: vi.fn(),
  detectFlashSize: vi.fn(),
  writeFlash: vi.fn(),
  after: vi.fn(),
}));
const disconnect = vi.hoisted(() => vi.fn());
vi.mock("esptool-js", () => ({
  ESPLoader: function ESPLoader() {
    return loader;
  },
  Transport: function Transport() {
    return { disconnect };
  },
}));

describe("firmwareForChip", () => {
  it("maps each supported chip exactly", () => {
    expect(firmwareForChip("ESP32", "4MB")).toBe("esp32");
    expect(firmwareForChip("ESP32-C3", "16MB")).toBe("esp32c3");
    expect(firmwareForChip("ESP32-S3", "8MB")).toBe("esp32s3");
    expect(firmwareForChip("ESP32-C61", "8MB")).toBe("esp32c61");
  });

  it("explains unsupported boards", () => {
    expect(() => firmwareForChip("ESP32-S2", "4MB")).toThrow(/has an ESP32-S2/);
    expect(() => firmwareForChip("ESP32-C61", "4MB")).toThrow(/needs 8 MB.*has 4MB/);
    expect(() => firmwareForChip("ESP32", "512KB")).toThrow(/needs 4 MB/);
    expect(() => firmwareForChip("ESP32", undefined)).toThrow(/unknown size/);
  });
});

describe("flashEsp32", () => {
  const options = () => ({
    getFirmware: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3]).buffer),
    onStage: vi.fn(),
    onLog: vi.fn(),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    loader.main.mockResolvedValue("ESP32-C61");
    loader.detectFlashSize.mockResolvedValue("8MB");
    loader.writeFlash.mockResolvedValue(undefined);
    disconnect.mockResolvedValue(undefined);
  });

  it("writes the merged image at 0 and restarts the board", async () => {
    const o = options();
    await flashEsp32({} as SerialPort, o);
    expect(o.getFirmware).toHaveBeenCalledWith("esp32c61");
    const [{ fileArray }] = loader.writeFlash.mock.calls[0] as [{ fileArray: { data: Uint8Array; address: number }[] }];
    expect(fileArray).toEqual([{ data: new Uint8Array([1, 2, 3]), address: 0 }]);
    expect(loader.after).toHaveBeenCalledWith("hard_reset");
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("does not ask for firmware, which rotates the token, for a board it cannot flash", async () => {
    loader.detectFlashSize.mockResolvedValue("4MB");
    const o = options();
    await expect(flashEsp32({} as SerialPort, o)).rejects.toThrow(/needs 8 MB/);
    expect(o.getFirmware).not.toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("releases the port when writing fails", async () => {
    loader.writeFlash.mockRejectedValue(new Error("timeout"));
    await expect(flashEsp32({} as SerialPort, options())).rejects.toThrow("timeout");
    expect(loader.after).not.toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalledOnce();
  });
});
