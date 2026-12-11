import { ref, type Ref } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import { useScriptEditor } from '@/composables/useScriptEditor';

const scriptMocks = vi.hoisted(() => ({
  upload: vi.fn(),
  getVersion: vi.fn(),
  getCurrent: vi.fn(),
  getVersions: vi.fn(),
  deployVersion: vi.fn(),
}));

vi.mock('@/services/api.service', () => ({
  scriptService: scriptMocks,
}));

function makeEditor(deviceId: Ref<string>) {
  return useScriptEditor({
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
