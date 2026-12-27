import {
  alertRuleService,
  deviceService,
  envVarService,
  type ExampleDetail,
  panelService,
  scriptService,
} from '@/services/api.service';

/**
 * Puts an automation of the gallery on a device. It can run again after an
 * error: alerts and cards that are already there are not added twice.
 */
export async function installExample(
  projectId: string,
  deviceId: string,
  example: ExampleDetail,
  variables: Record<string, string>,
): Promise<void> {
  const filled = Object.entries(variables).filter(([, value]) => value.trim());
  if (filled.length > 0) await envVarService.set(projectId, Object.fromEntries(filled));

  // Before the script, whose deploy restarts the board.
  await deviceService.setEntities(projectId, deviceId, example.entities);

  if (example.alerts.length > 0) {
    const { rules } = await alertRuleService.list(projectId, deviceId);
    for (const alert of example.alerts) {
      if (rules.some((rule) => rule.name === alert.name)) continue;
      await alertRuleService.create(projectId, deviceId, alert);
    }
  }

  await scriptService.upload(projectId, deviceId, {
    script: example.script,
    message: `Gallery: ${example.title}`,
  });

  if (example.panel.length > 0) {
    const cards = await panelService.get(projectId);
    const known = new Set(cards.map((card) => JSON.stringify(card)));
    const added = example.panel.filter((card) => !known.has(JSON.stringify(card)));
    if (added.length > 0) await panelService.set(projectId, [...cards, ...added]);
  }
}
