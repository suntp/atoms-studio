import { Tiktoken } from 'js-tiktoken/lite';
import encoding from 'js-tiktoken/ranks/o200k_base';
import { envelopeBody } from './context.ts';

const tokenizer = new Tiktoken(encoding);
export const countText = (text: string) => tokenizer.encode(text, [], []).length;
export const emptyBodyTokens = countText(JSON.stringify(envelopeBody(null, '', [])));

export function draftTextTokens(request: string, attachments: { name: string; text: string }[]) {
  const body = envelopeBody(
    null,
    request.trim() || (attachments.length ? '请分析这些附件。' : ''),
    attachments,
  );
  return Math.max(0, countText(JSON.stringify(body)) - emptyBodyTokens);
}
