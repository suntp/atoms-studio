import { normalizeContext } from '@earendil-works/pi-ai';
import { prepareResponsesPrompt } from '@earendil-works/pi-ai/api/openai-responses-shared';
import { envelopeBody, type NextContext, type RouteSetup } from '../shared/context.ts';
import type { ModelId } from '../shared/types.ts';
import type { PluginId, AgentSkill } from '../shared/workbench.ts';
import { providerModels } from './config.ts';
import { classifyInstructions, routingTool } from './delivery.ts';
import { agentInstructions, instructions, pluginManifest, skillGuidance, runPrompt } from './prompt.ts';
import { countText, measureModelInput } from './tokens.ts';

// The run UUID is assigned at submission. Only its tokenization can vary for an otherwise identical new chat.
const sampleRun = '864b3d21-4a70-46b9-a382-cd761e90fb54';
const blankEnvelope = JSON.stringify({ ...envelopeBody(null, '', []), recentConversation: [] });
const cached = new Map<string, NextContext['setup']>();

function routingSetup(modelId: ModelId, installed: PluginId[], skills: AgentSkill[] = []): RouteSetup {
  const model = providerModels.getModel('openai', modelId);
  if (!model || model.api !== 'openai-responses')
    throw new Error('Missing Responses model for context estimation');
  const system = countText(instructions) + countText(classifyInstructions);
  const plugins = countText(pluginManifest(installed));
  const skillTokens = countText(skillGuidance(skills));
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
            instructions: '<instructions>\n' + agentInstructions(installed, skills) + '\n</instructions>',
          },
          toolsAdded: [routingTool],
          timestamp: 0,
        },
        {
          role: 'user',
          content: [{ type: 'text', text: runPrompt(sampleRun, blankEnvelope) }],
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
  const { total, tools } = measureModelInput({
    instructions: classifyInstructions,
    input,
    tools: requestTools,
  });
  return {
    system,
    skillTokens,
    skillCount: skills.length,
    plugins,
    tools,
    framing: total - system - plugins - tools - skillTokens,
    toolNames: [routingTool.name],
    pluginCount: installed.length,
  };
}
export function routingSetups(installed: PluginId[], skills: AgentSkill[] = []): NextContext['setup'] {
  const key = JSON.stringify([installed, skills]);
  const saved = cached.get(key);
  if (saved) return saved;
  const setup = {
    'gpt-6.2-sol': routingSetup('gpt-6.2-sol', installed, skills),
    'gpt-6.2-astra': routingSetup('gpt-6.2-astra', installed, skills),
  };
  if (cached.size >= 32) cached.delete(cached.keys().next().value!);
  cached.set(key, setup);
  return setup;
}
