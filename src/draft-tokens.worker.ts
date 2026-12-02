import { draftTextTokens } from '../shared/tokenizer.ts';

self.onmessage = (
  event: MessageEvent<{ id: number; request: string; attachments: { name: string; text: string }[] }>,
) => {
  const { id, request, attachments } = event.data;
  self.postMessage({ id, tokens: draftTextTokens(request, attachments) });
};
