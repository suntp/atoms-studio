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
export function measureModelInput(body: { instructions?: unknown; input?: unknown; tools?: unknown }) {
  const instructions = typeof body.instructions === 'string' ? countText(body.instructions) : 0;
  const tools = Array.isArray(body.tools) && body.tools.length ? countText(JSON.stringify(body.tools)) : 0;
  let setup = instructions + tools,
    total = setup;
  const input = Array.isArray(body.input) ? body.input : body.input == null ? [] : [body.input];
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
    if (item?.role === 'system' || item?.role === 'developer') setup += tokens;
  }
  return { total, setup, tools };
}
