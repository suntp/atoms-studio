import type { Tool } from '@earendil-works/pi-ai';
import type { PluginId } from '../shared/workbench.ts';
import { builderTools } from './builder-tools.ts';
import { pluginExtensions } from './extensions.ts';
import { routingTool } from './delivery.ts';
import { readDefinition } from './skills.ts';
import type { Store } from './store.ts';

// The estimator uses the actual Pi extension registrations, in the same order as the worker.
export function functionCatalog(db: Store, installed: PluginId[]): Tool[] {
  const addons = pluginExtensions(db);
  return [
    ...builderTools(db),
    ...Object.entries(addons)
      .filter(([key]) => installed.includes(key as PluginId))
      .flatMap(([, ext]) => ext.tools ?? []),
  ].map(({ name, description, parameters }) => ({ name, description, parameters }));
}
export function routingChoice(canRead: boolean) {
  const allowed = [routingTool.name, readDefinition.name].map((name) => ({
    type: 'function' as const,
    name,
  }));
  return canRead
    ? { type: 'allowed_tools' as const, mode: 'required' as const, tools: allowed }
    : { type: 'function' as const, name: routingTool.name };
}
