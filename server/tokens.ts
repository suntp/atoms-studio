import { Tiktoken } from 'js-tiktoken/lite';
import encoding from 'js-tiktoken/ranks/o200k_base';
const tokenizer = new Tiktoken(encoding);
export const countText = (text: string) => tokenizer.encode(text, [], []).length;
export function payloadTokens(body: unknown) {
  let images = 0;
  const text = JSON.stringify(body, (_key, v) => {
    if (typeof v === 'string' && v.startsWith('data:image/') && v.includes(';base64,')) {
      images++;
      return '[image]';
    }
    return v;
  });
  return countText(text) + images * 2200 + 96;
}
