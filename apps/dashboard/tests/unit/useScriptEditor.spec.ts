import { ref, type Ref } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import { useScriptEditor } from '@/composables/useScriptEditor';
import type { FlashDeviceType } from '@/services/api.service';

const scriptMocks = vi.hoisted(() => ({
  upload: vi.fn(),
  getVersion: vi.fn(),
  getCurrent: vi.fn(),
  getVersions: vi.fn(),
  deployVersion: vi.fn(),
}));

const exampleMocks = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn() }));

vi.mock('@/services/api.service', () => ({
  scriptService: scriptMocks,
  exampleService: exampleMocks,
}));

function makeEditor(deviceId: Ref<string>, type: FlashDeviceType | null = null) {
  return useScriptEditor({
    board: ref(type),
    projectId: ref('proj-1'),
    deviceId,
    $q: { notify: vi.fn(), dialog: vi.fn() } as never,
    onDeployed: vi.fn(),
  });
}

describe('useScriptEditor device-switch guards', () => {
  it('does not overwrite the editor baseline when the device changes mid-deploy', async () => {
    let finishUpload: (() => void) | undefined;
    scriptMocks.upload.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishUpload = resolve;
        }),
    );
    const deviceId = ref('dev-1');
    const editor = makeEditor(deviceId);
    editor.scriptContent.value = 'old device script';

    const deploying = editor.deployScript();
    deviceId.value = 'dev-2';
    editor.scriptContent.value = '';

    finishUpload?.();
    await deploying;

    // The old content must not become the new device's saved baseline.
    expect(editor.savedScript.value).toBe('');
    expect(editor.deployMessage.value).toBe('');
  });

  it('drops a version response for a device the user already left', async () => {
    let finishFetch: ((value: { script: string; version_id: string }) => void) | undefined;
    scriptMocks.getVersion.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishFetch = resolve;
        }),
    );
    const deviceId = ref('dev-1');
    const editor = makeEditor(deviceId);

    const viewing = editor.viewVersion('v1');
    deviceId.value = 'dev-2';
    finishFetch?.({ script: 'old', version_id: 'v1' });
    await viewing;

    expect(editor.viewingVersion.value).toBeNull();
    expect(editor.showVersionDialog.value).toBe(false);
  });
});

describe('templates of the gallery', () => {
  it('offers what the board can run and loads it with the pins of that board', async () => {
    exampleMocks.list.mockResolvedValue({
      categories: [],
      examples: [
        { id: 'blink', title: 'Blink', boards: ['pico-w', 'esp32'] },
        { id: 'strip', title: 'LED strip', boards: ['pico-w'] },
      ],
    });
    exampleMocks.get.mockResolvedValue({ script: 'const LED_PIN = 18;' });
    const editor = makeEditor(ref('dev-1'), 'esp32');
    await editor.fetchTemplates();
    expect(editor.templates.value).toEqual([{ label: 'Blink', value: 'blink' }]);

    await editor.loadTemplate('blink');
    expect(exampleMocks.get).toHaveBeenCalledWith('blink', 'esp32');
    expect(editor.scriptContent.value).toBe('const LED_PIN = 18;');
  });
});
