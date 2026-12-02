import { normalizeContext } from '@earendil-works/pi-ai';
import { prepareResponsesPrompt } from '@earendil-works/pi-ai/api/openai-responses-shared';
import { envelopeBody, type NextContext, type RouteSetup } from '../shared/context.ts';
import type { ModelId } from '../shared/types.ts';
import type { PluginId, AgentSkill } from '../shared/workbench.ts';
import { providerModels } from './config.ts';
import { classifyInstructions } from './delivery.ts';
import { functionCatalog, routingChoice } from './tool-catalog.ts';
import { agentInstructions, instructions, runPrompt } from './prompt.ts';
import { skillPrompt } from './skills.ts';
import type { Store } from './store.ts';
import { countText, measureModelInput } from './tokens.ts';

// The run UUID is assigned at submission. Only its tokenization can vary for an otherwise identical new chat.
const sampleRun = '864b3d21-4a70-46b9-a382-cd761e90fb54';
const cached = new Map<string, NextContext['setup']>();

export function initialRequest(
  db: Store,
  modelId: ModelId,
  installed: PluginId[],
  skills: AgentSkill[] = [],
  request = '',
) {
  const envelope = JSON.stringify({ ...envelopeBody(null, request, []), recentConversation: [] });
  const model = providerModels.getModel('openai', modelId);
  if (!model || model.api !== 'openai-responses')
    throw new Error('Missing Responses model for context estimation');
  // Pi Durable wraps the instructions section. The provider serializes its tool schema with the same
  // request-level declarations used by the live route. This pure conversion never opens a model stream.
  const { input, requestTools } = prepareResponsesPrompt(
    model,
    normalizeContext({
      messages: [
        {
          role: 'system',
          content: '',
          sections: {
            instructions:
              '<instructions>\n' + agentInstructions(installed, skills, request) + '\n</instructions>',
          },
          toolsAdded: functionCatalog(db, installed),
          timestamp: 0,
        },
        {
          role: 'user',
          content: [{ type: 'text', text: runPrompt(sampleRun, envelope) }],
          timestamp: 0,
        },
      ],
    }),
    new Set(['openai']),
    {
      toolOptions: {
        supportsStrictMode: !!(
          model.compat &&
          'supportsStrictMode' in model.compat &&
          model.compat.supportsStrictMode
        ),
      },
    },
  );
  return {
    model: modelId,
    instructions: classifyInstructions,
    tools: [...requestTools, ...(installed.includes('search') ? [{ type: 'web_search' as const }] : [])],
    input,
    tool_choice: routingChoice(!!(installed.length || skills.length)),
    store: false,
    parallel_tool_calls: false,
    reasoning: { effort: 'low' },
    max_output_tokens: 1024,
  };
}
function routingSetup(
  db: Store,
  modelId: ModelId,
  installed: PluginId[],
  skills: AgentSkill[] = [],
): RouteSetup {
  const system = countText(instructions) + countText(classifyInstructions);
  const plugins = countText(skillPrompt(installed));
  const skillTokens = Math.max(0, countText(skillPrompt(installed, skills)) - plugins);
  const request = initialRequest(db, modelId, installed, skills);
  const { total, tools } = measureModelInput(request);
  return {
    system,
    skillTokens,
    skillCount: skills.length,
    plugins,
    tools,
    framing: total - system - plugins - tools - skillTokens,
    toolNames: request.tools.map((t) => ('name' in t ? String(t.name) : t.type)),
    pluginCount: installed.length,
  };
}
export function routingSetups(
  db: Store,
  installed: PluginId[],
  skills: AgentSkill[] = [],
): NextContext['setup'] {
  const key = JSON.stringify([installed, skills]);
  const saved = cached.get(key);
  if (saved) return saved;
  const setup = {
    'gpt-6.2-sol': routingSetup(db, 'gpt-6.2-sol', installed, skills),
    'gpt-6.2-astra': routingSetup(db, 'gpt-6.2-astra', installed, skills),
  };
  if (cached.size >= 32) cached.delete(cached.keys().next().value!);
  cached.set(key, setup);
  return setup;
}
