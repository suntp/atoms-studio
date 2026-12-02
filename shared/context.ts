import type { ModelId } from './types.ts';

export type ContextParts = {
  tools: number;
  mcp: number;
  skills: number;
  system: number;
  other: number;
  messages: number;
};
export type RouteSetup = {
  system: number;
  tools: number;
  toolNames: string[];
  plugins: number;
  pluginCount: number;
  framing: number;
  skillTokens?: number;
  skillCount?: number;
};
export type NextContext = {
  setup: Record<ModelId, RouteSetup>;
  project: number;
  emptyBodyTokens: number;
  recentTurns: number[]; // Token lengths in newest-first order, as in Store.memory.
};
export type DraftCost = { text: number; images: number };
export const emptyDraft: DraftCost = { text: 0, images: 0 };
export const imageTokenEstimate = 2200;

export function historyBudget(max: number, bodyTokens: number, images: number) {
  return Math.max(0, Math.min(Math.floor(max * 0.65), max - bodyTokens - images * imageTokenEstimate - 3500));
}

export function envelopeBody(
  base: { title: string; requirements: string[] } | null,
  request: string,
  attachments: { name: string; text: string }[],
) {
  return { base, request, attachments };
}

export function projectContext(
  plan: NextContext,
  model: ModelId,
  max: number,
  draft: DraftCost = emptyDraft,
) {
  const setup = plan.setup[model];
  const budget = historyBudget(max, plan.emptyBodyTokens + draft.text, draft.images);
  let history = 0,
    turns = 0;
  for (const n of plan.recentTurns) {
    if (history + n > budget) break;
    history += n;
    turns++;
  }
  const retained = plan.project + history + Math.max(0, turns - 1);
  const draftTokens = draft.text + draft.images * imageTokenEstimate;
  const used =
    setup.system +
    (setup.skillTokens ?? 0) +
    setup.tools +
    setup.plugins +
    setup.framing +
    retained +
    draftTokens;
  const parts: ContextParts = {
    tools: setup.tools,
    mcp: 0,
    skills: setup.plugins + (setup.skillTokens ?? 0),
    system: setup.system,
    other: setup.framing,
    messages: retained + draftTokens,
  };
  return { used, setup, retained, turns, draftTokens, parts };
}

export function windowPercent(used: number, max: number) {
  const pct = Math.max(0, Math.min(100, (100 * used) / max));
  const format = (value: number) =>
    value > 0 && value < 0.1
      ? '<0.1%'
      : value < 100 && value > 99.9
        ? '>99.9%'
        : Number(value.toFixed(1)) + '%';
  return { pct, used: format(pct), remaining: format(100 - pct) };
}

export function reconcileParts(parts: ContextParts, input: number | null, output: number): ContextParts {
  if (input === null) return parts;
  const total = Object.values(parts).reduce((a, b) => a + b, 0);
  if (!total) return { ...parts, other: input, messages: output };
  const counted = { ...parts };
  let sum = 0,
    assigned = 0;
  for (const key of Object.keys(parts) as (keyof ContextParts)[]) {
    sum += parts[key];
    const end = Math.round((input * sum) / total);
    counted[key] = end - assigned;
    assigned = end;
  }
  counted.messages += output;
  return counted;
}
