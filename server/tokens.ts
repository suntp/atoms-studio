import type { ContextParts } from '../shared/context.ts';
import { countText } from '../shared/tokenizer.ts';
import { imageTokenEstimate } from '../shared/context.ts';
export { countText };

function serializedTokens(body: unknown) {
  let images = 0;
  const text = JSON.stringify(body, (_key, v) => {
    if (typeof v === 'string' && v.startsWith('data:image/') && v.includes(';base64,')) {
      images++;
      return '[image]';
    }
    return v;
  });
  return countText(text) + images * imageTokenEstimate;
}
export function payloadTokens(body: unknown) {
  return serializedTokens(body) + 96;
}
// Count text blocks as the model sees them. Escaping transport JSON a second time would inflate
// code snippets and histories containing quotes and newlines.
function isSkillRead(raw: string) {
  try {
    return /^\/atoms\/skills\/(?:builtin|installed)\/[\w-]+\/SKILL\.md$/.test(JSON.parse(raw).path);
  } catch {
    return false;
  }
}
export function measureModelInput(
  body: { instructions?: unknown; input?: unknown; tools?: unknown; tool_choice?: unknown },
  sections?: { skills: string; plugins: string },
) {
  const instructions = typeof body.instructions === 'string' ? countText(body.instructions) : 0;
  const tools = Array.isArray(body.tools) && body.tools.length ? countText(JSON.stringify(body.tools)) : 0;
  let setup = instructions + tools,
    total = setup + (body.tool_choice ? countText(JSON.stringify(body.tool_choice)) : 0),
    systemText = instructions,
    messageText = 0;
  const input = Array.isArray(body.input) ? body.input : body.input == null ? [] : [body.input];
  const skillCalls = new Set(
    input
      .filter(
        (i) =>
          i?.type === 'function_call' &&
          i.name === 'read' &&
          typeof i.arguments === 'string' &&
          isSkillRead(i.arguments),
      )
      .map((i) => i.call_id),
  );
  let loadedSkillTokens = 0;
  for (const item of input) {
    let content = 0;
    const structure = JSON.stringify(item, (key, value) => {
      if (typeof value !== 'string') return value;
      if (value.startsWith('data:image/') && value.includes(';base64,')) {
        content += imageTokenEstimate;
        return '[image]';
      }
      if (key === 'text' || key === 'content' || key === 'arguments' || key === 'output' || key === '') {
        content += countText(value);
        return '';
      }
      return value;
    });
    const tokens = countText(structure) + content;
    total += tokens;
    if (item?.role === 'system' || item?.role === 'developer') {
      setup += tokens;
      systemText += content;
    } else if (item?.type === 'function_call_output' && skillCalls.has(item.call_id))
      loadedSkillTokens += content;
    else messageText += content;
  }
  const skills = Math.min(systemText, sections?.skills ? countText(sections.skills) : 0);
  const plugins = Math.min(systemText - skills, sections?.plugins ? countText(sections.plugins) : 0);
  const system = systemText - skills - plugins;
  const isMcp = (tool: { type?: string }) => tool.type === 'mcp';
  const mcpTools = Array.isArray(body.tools) ? body.tools.filter(isMcp) : [];
  const mcp = mcpTools.length ? Math.min(tools, countText(JSON.stringify(mcpTools))) : 0;
  const parts: ContextParts = {
    tools: tools - mcp,
    mcp,
    skills: skills + plugins + loadedSkillTokens,
    system,
    messages: messageText,
    other: total - tools - skills - plugins - loadedSkillTokens - system - messageText,
  };
  return { total, setup, tools, parts };
}
