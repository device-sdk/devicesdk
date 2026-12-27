import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProjectFirmwarePanel from "@/components/ProjectFirmwarePanel.vue";
import { attemptProblem, formatVersion } from "@/lib/firmwareState";
import type { DeviceFirmware } from "@/services/api.service";

const service = vi.hoisted(() => ({
  getProject: vi.fn(),
  approve: vi.fn(),
  update: vi.fn(),
}));
const notify = vi.hoisted(() => vi.fn());
vi.mock("@/services/api.service", () => ({ firmwareService: service }));
vi.mock("quasar", async (original) => ({
  ...(await original<typeof import("quasar")>()),
  useQuasar: () => ({ notify }),
}));

const slot = { template: "<div><slot /></div>" };
const stubs = {
  "q-banner": slot,
  "q-btn": { props: ["label"], template: "<button>{{ label }}</button>" },
  "q-table": {
    props: ["rows"],
    template:
      '<div><div v-for="row in rows" :key="row.device_id" class="row"><slot name="body" v-bind="{ row }" /></div></div>',
  },
  "q-tr": slot,
  "q-td": slot,
  "q-linear-progress": true,
  "q-dialog": { props: ["modelValue"], template: '<div v-if="modelValue" class="dialog"><slot /></div>' },
  "q-card": slot,
  "q-card-section": slot,
  "q-card-actions": slot,
};

const device = (over: Partial<DeviceFirmware>): DeviceFirmware => ({
  device_id: "a",
  name: null,
  state: "up_to_date",
  device_type: "esp32c61",
  firmware_version: "1.0.0+0000000001",
  update: null,
  last_attempt: null,
  ...over,
});
const outdated = (id: string, approved: boolean) =>
  device({
    device_id: id,
    state: "update_available",
    update: { target: "esp32c61-8mb", build: 2, version: "1.1.0+0000000002", approved },
  });
const updatingDevice = device({
  state: "updating",
  last_attempt: { build: 2, status: "downloading", result_code: null, updated_at: 1 },
});

const render = async (...devices: DeviceFirmware[]) => {
  service.getProject.mockResolvedValue({ releases: [], devices });
  const wrapper = mount(ProjectFirmwarePanel, {
    props: { projectId: "demo" },
    global: { stubs, directives: { "close-popup": {} } },
  });
  await flushPromises();
  return wrapper;
};
type Wrapper = Awaited<ReturnType<typeof render>>;
const click = async (wrapper: Wrapper, label: string, scope = "") => {
  const button = wrapper.findAll(`${scope} button`.trim()).find((b) => b.text() === label);
  if (!button) throw new Error(`no button ${label}`);
  await button.trigger("click");
  await flushPromises();
};

describe("ProjectFirmwarePanel", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    service.approve.mockResolvedValue(undefined);
    service.update.mockResolvedValue({ sent: 1, devices: [] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("approves the release once, then updates every outdated device", async () => {
    const wrapper = await render(outdated("a", false), outdated("b", false), device({ device_id: "c" }));
    expect(wrapper.text()).toContain("1.1.0 (build 2) available");
    await click(wrapper, "Update all 2 devices");
    expect(service.update).not.toHaveBeenCalled();
    await click(wrapper, "Update", ".dialog");
    expect(service.approve.mock.calls).toEqual([["esp32c61-8mb"]]);
    expect(service.update.mock.calls).toEqual([["demo", ["a", "b"]]]);
  });

  it("skips the approval when it is already done", async () => {
    const wrapper = await render(outdated("a", true));
    await click(wrapper, "Update", ".row");
    await click(wrapper, "Update", ".dialog");
    expect(service.approve).not.toHaveBeenCalled();
    expect(service.update).toHaveBeenCalledOnce();
  });

  it("sends nothing and shows the reason when the approval fails", async () => {
    service.approve.mockRejectedValue(new Error("no attestation"));
    const wrapper = await render(outdated("a", false));
    await click(wrapper, "Update 1 device");
    await click(wrapper, "Update", ".dialog");
    expect(service.update).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ message: "no attestation" }));
  });

  it("polls only while a device is updating", async () => {
    const wrapper = await render(updatingDevice);
    expect(wrapper.text()).toContain("Downloading");
    service.getProject.mockResolvedValue({ releases: [], devices: [device({})] });
    await vi.advanceTimersByTimeAsync(3000);
    expect(service.getProject).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(service.getProject).toHaveBeenCalledTimes(2);
  });

  it("stops polling after unmount", async () => {
    const wrapper = await render(updatingDevice);
    wrapper.unmount();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(service.getProject).toHaveBeenCalledTimes(1);
  });
});

describe("firmware state texts", () => {
  it("formats versions and failures", () => {
    expect(formatVersion("1.2.0+0000000042")).toBe("1.2.0 (build 42)");
    expect(formatVersion(null)).toBe("Unknown");
    expect(formatVersion(null, 7)).toBe("Build 7");
    const attempt = { build: 2, status: "failed", result_code: "sha256", updated_at: 1 };
    expect(attemptProblem(device({ last_attempt: attempt }))).toBe("The last update failed: sha256");
    expect(attemptProblem(device({ last_attempt: { ...attempt, status: "committed" } }))).toBeNull();
  });
});
