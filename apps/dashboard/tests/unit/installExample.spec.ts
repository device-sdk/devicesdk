import { beforeEach, expect, it, vi } from 'vitest';
import { installExample } from '@/lib/installExample';
import type { ExampleDetail } from '@/services/api.service';

const mocks = vi.hoisted(() => ({
  setVars: vi.fn(),
  setEntities: vi.fn(),
  listAlerts: vi.fn(),
  createAlert: vi.fn(),
  upload: vi.fn(),
  getPanel: vi.fn(),
  setPanel: vi.fn(),
}));
vi.mock('@/services/api.service', () => ({
  envVarService: { set: mocks.setVars },
  deviceService: { setEntities: mocks.setEntities },
  alertRuleService: { list: mocks.listAlerts, create: mocks.createAlert },
  scriptService: { upload: mocks.upload },
  panelService: { get: mocks.getPanel, set: mocks.setPanel },
}));

const card = { type: 'value', device: 'shed', entity: 'temperature' };
const other = { type: 'value', device: 'attic', entity: 'humidity' };
const alert = { name: 'Frost', entity_id: 'temperature', condition: 'below', value: 0, for_seconds: 0 };
const example = {
  title: 'Thermometer',
  script: 'export class A {}',
  entities: [{ entity_id: 'temperature' }],
  alerts: [alert],
  panel: [card],
} as unknown as ExampleDetail;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listAlerts.mockResolvedValue({ rules: [], delivery: true });
  mocks.getPanel.mockResolvedValue([other]);
});

it('adds everything and keeps the cards that are there', async () => {
  await installExample('home', 'shed', example, { LATITUDE: '38.7', LONGITUDE: '' });
  expect(mocks.setVars).toHaveBeenCalledWith('home', { LATITUDE: '38.7' });
  expect(mocks.setEntities).toHaveBeenCalledWith('home', 'shed', example.entities);
  expect(mocks.createAlert).toHaveBeenCalledWith('home', 'shed', alert);
  expect(mocks.upload).toHaveBeenCalledWith('home', 'shed', {
    script: example.script,
    message: 'Gallery: Thermometer',
  });
  expect(mocks.setPanel).toHaveBeenCalledWith('home', [other, card]);
});

it('adds no alert or card twice', async () => {
  mocks.listAlerts.mockResolvedValue({ rules: [alert], delivery: true });
  mocks.getPanel.mockResolvedValue([card]);
  await installExample('home', 'shed', example, {});
  expect(mocks.setVars).not.toHaveBeenCalled();
  expect(mocks.createAlert).not.toHaveBeenCalled();
  expect(mocks.setPanel).not.toHaveBeenCalled();
});
