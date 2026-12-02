import { resolve } from 'node:path';
import { createModels } from '@earendil-works/pi-ai/models';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import { MODEL_NAMES, type Catalog, type ModelId } from '../shared/types.ts';

export class PublicError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export const providerModels = createModels();
providerModels.setProvider(openaiProvider());
export function prices(model: ModelId) {
  const entry = providerModels.getModel('openai', model);
  if (!entry) throw new Error('Configured model is absent from the Pi catalog');
  return entry.cost;
}
function numberSetting(key: string, fallback: number, min: number, max: number) {
  const v = Number(process.env[key] ?? fallback);
  if (!Number.isFinite(v) || v < min || v > max) throw new Error(`Invalid ${key}`);
  return v;
}
const models = (process.env.OPENAI_MODELS ?? 'gpt-6.2-sol,gpt-6.2-astra')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
if (!models.length || models.some((m) => !Object.hasOwn(MODEL_NAMES, m)))
  throw new Error('Invalid OPENAI_MODELS');
export const config = {
  port: numberSetting('PORT', 4317, 1, 65535),
  host: process.env.HOST ?? '127.0.0.1',
  directory: resolve(process.env.DATA_DIR ?? 'data'),
  models: [...new Set(models)] as ModelId[],
  dailyMicros: Math.floor(numberSetting('DAILY_BUDGET_USD', 50, 0.01, 1000) * 1e6),
  visitorMicros: Math.floor(numberSetting('VISITOR_BUDGET_USD', 20, 0.01, 1000) * 1e6),
  maxOutput: 8000,
  maxCalls: 8,
  maxActive: Math.trunc(numberSetting('AGENT_CONCURRENCY', 8, 1, 32)),
  maxProjects: 30,
};
export function catalog(): Catalog {
  return { defaultId: config.models[0], available: process.env.OPENAI_API_KEY ? config.models : [] };
}
export function resolveModel(choice: string, preferred = config.models[0]): ModelId {
  const id = choice === 'default' ? preferred : choice;
  if (!catalog().available.includes(id as ModelId)) throw new PublicError(503, '所选模型当前不可用。');
  return id as ModelId;
}
