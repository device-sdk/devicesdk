import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ServerBackupsCard from "@/components/ServerBackupsCard.vue";

const mocks = vi.hoisted(() => ({ getDaily: vi.fn(), runDaily: vi.fn() }));
vi.mock("@/services/api.service", () => ({ backupService: mocks }));

const daily = {
  enabled: true,
  hour: 3,
  keep: 7,
  running: false,
  own_passphrase: false,
  last_backup_id: "b1",
  last_success_at: "2026-01-02T03:00:00.000Z",
  next_at: "2026-01-03T03:00:00.000Z",
  error: null as string | null,
  copies: [] as { target: string; backup_id: null; at: string | null; error: string | null }[],
};

const render = async () => {
  const wrapper = mount(ServerBackupsCard);
  await flushPromises();
  return wrapper;
};

describe("ServerBackupsCard", () => {
  beforeEach(() => {
    mocks.getDaily.mockReset().mockResolvedValue(daily);
    mocks.runDaily.mockReset();
  });

  it("shows the last and the next backup", async () => {
    const wrapper = await render();
    expect(wrapper.text()).toContain("Healthy");
    expect(wrapper.text()).toContain("Jan 2, 2026");
    expect(wrapper.text()).toContain("Keeps the last 7 daily backups");
  });

  it("says that it failed when only a copy failed", async () => {
    mocks.getDaily.mockResolvedValue({
      ...daily,
      copies: [{ target: "s3", backup_id: null, at: null, error: "Access denied" }],
    });
    const wrapper = await render();
    expect(wrapper.text()).toContain("Failed");
    expect(wrapper.text()).toContain("Access denied");
  });

  it("runs a backup and shows its result", async () => {
    mocks.getDaily.mockResolvedValue({ ...daily, enabled: false, last_success_at: null });
    mocks.runDaily.mockResolvedValue({ ...daily, enabled: false, error: "No space left" });
    const wrapper = await render();
    expect(wrapper.text()).toContain("Off");
    expect(wrapper.text()).toContain("Never");
    await wrapper.get('[label="Back up now"]').trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("No space left");
  });
});
